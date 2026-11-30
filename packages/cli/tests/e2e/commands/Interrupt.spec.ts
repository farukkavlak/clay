import { State } from '@clay/core';
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APART_MS, clay } from '../helpers';

// `after` reads `slow`, so it runs after it.
// `slow` makes its mark from the shell: a child that exits 0 during an interrupt lets the shell go on.
const config = `resource "command_exec" "slow" {
  command = ": > started.txt; sleep 3; touch made.txt"
}

resource "command_exec" "after" {
  command = "touch after.txt # \${command_exec.slow.id}"
}
`;

interface Ended {
  code: number | null;
  stderr: string;
}

describe('an interrupted apply', () => {
  let dir: string;

  const file = (name: string) => path.join(dir, name);

  const exists = (name: string) =>
    fs.access(file(name)).then(
      () => true,
      () => false
    );

  const held = async () => Object.keys((JSON.parse(await fs.readFile(file('clay.state.json'), 'utf8')) as State).resources);

  let group: number | undefined;

  /** Sent once `slow` runs, to the Clay process alone or, as a terminal's Ctrl-C does, to its whole process group. */
  const interrupted = async (signals: NodeJS.Signals[], { toGroup = false, apart = APART_MS, nodeFlags = [] as string[] } = {}): Promise<Ended> => {
    const child: ChildProcess = spawn('node', [...nodeFlags, clay, 'apply', '--yes'], { cwd: dir, detached: true });
    group = child.pid;
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdout!.resume();
    const exited = once(child, 'exit');

    while (!(await exists('started.txt'))) await sleep(20);

    for (const [index, signal] of signals.entries()) {
      if (index > 0) {
        // Signals sent close together merge into one, so the next waits for the handler.
        while (!stderr.includes(' received. ')) await sleep(10);
        await sleep(apart);
      }
      if (toGroup) process.kill(-child.pid!, signal);
      else child.kill(signal);
    }

    const [code] = (await exited) as [number | null];
    return { code, stderr: stripVTControlCharacters(stderr) };
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-interrupt-'));
    await promisify(execFile)('node', [clay, 'init'], { cwd: dir });
    await fs.writeFile(file('main.clay'), config, 'utf8');
  });

  afterEach(async () => {
    // A second interrupt leaves the command running.
    try {
      process.kill(-group!, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('lets what runs finish, records it, starts nothing more and unlocks', async () => {
    const { code, stderr } = await interrupted(['SIGINT']);

    expect(code).toBe(130);
    expect(stderr).toContain('Apply interrupted');
    expect(await exists('made.txt')).toBe(true);
    expect(await exists('after.txt')).toBe(false);
    expect(await held()).toEqual(['command_exec.slow']);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it('plans only what the interrupt left', async () => {
    await interrupted(['SIGINT']);

    const { stdout } = await promisify(execFile)('node', [clay, 'plan'], { cwd: dir });

    expect(stripVTControlCharacters(stdout)).toContain('1 to add, 0 to change, 0 to destroy');
  });

  it('exits at once on a second interrupt and says the lock is left', async () => {
    const { code, stderr } = await interrupted(['SIGINT', 'SIGINT']);

    expect(code).toBe(130);
    expect(stderr).toContain('Exiting now');
    expect(await exists('made.txt')).toBe(false);
    expect(await exists('clay.state.json.lock')).toBe(true);
  });

  it.each<[NodeJS.Signals, number]>([
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ])('lets what runs finish on %s, however often it comes, and unlocks', async (signal, exitCode) => {
    const { code, stderr } = await interrupted([signal, signal]);

    expect(code).toBe(exitCode);
    expect(stderr).toContain(`${signal} received. Starting nothing new`);
    expect(await exists('after.txt')).toBe(false);
    expect(await held()).toEqual(['command_exec.slow']);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it.each(['stdout', 'stderr'])('goes on when the closed terminal takes no more %s', async (output) => {
    const closing = `process.once('SIGHUP', () => {
      const error = Object.assign(new Error('write EIO'), { code: 'EIO' });
      process.${output}._write = (chunk, encoding, done) => setImmediate(done, error);
    });`;
    await fs.writeFile(file('closing.cjs'), closing, 'utf8');
    const { code } = await interrupted(['SIGHUP'], { nodeFlags: ['--require', './closing.cjs'] });

    expect(code).toBe(129);
    expect(await held()).toEqual(['command_exec.slow']);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it('goes on when a CI that sent SIGINT sends SIGTERM', async () => {
    const { code } = await interrupted(['SIGINT', 'SIGTERM']);

    expect(code).toBe(130);
    expect(await held()).toEqual(['command_exec.slow']);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it('exits at once on a Ctrl-C after SIGTERM', async () => {
    const { code, stderr } = await interrupted(['SIGTERM', 'SIGINT']);

    expect(code).toBe(130);
    expect(stderr).toContain('Exiting now');
    expect(await exists('clay.state.json.lock')).toBe(true);
  });

  it('counts a Ctrl-C that comes twice at once as one', async () => {
    const { code, stderr } = await interrupted(['SIGINT', 'SIGINT'], { apart: 0 });

    expect(code).toBe(130);
    expect(stderr).not.toContain('Exiting now');
    expect(await held()).toEqual(['command_exec.slow']);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it('reports the command a terminal Ctrl-C stops as failed, and unlocks', async () => {
    const { code, stderr } = await interrupted(['SIGINT'], { toGroup: true });

    expect(code).toBe(130);
    expect(stderr).toContain('Failed: command_exec.slow');
    expect(await exists('made.txt')).toBe(false);
    expect(await held()).toEqual([]);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });
});
