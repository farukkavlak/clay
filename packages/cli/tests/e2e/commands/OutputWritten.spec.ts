import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay, clayOutput, installPackage } from '../helpers';

/** More than a pipe and the buffer of its reader hold. */
const LONG = 600_000;

/** Long enough after its first output for a command that does not wait for its reader to be gone. */
const SLOW_MS = 300;

/** How long the long text in `read` is: the text itself in a failure would flood the log. */
const longIn = (read: string) => /x{100,}/.exec(read)?.[0].length;

describe('a command whose output is read slowly', () => {
  let dir: string;
  let child: ChildProcess | undefined;

  const configure = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config);

  /** What the command wrote to `stream`, read by a reader that starts late, and its exit code. */
  const readSlowly = async (stream: 'stdout' | 'stderr', ...args: string[]) => {
    const started = spawn('node', [clay, ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    child = started;
    const exited = once(started, 'close');
    started[stream === 'stdout' ? 'stderr' : 'stdout'].resume();

    // Listened to from the start, since Node throws away what nothing listens to once the command is gone.
    let read = '';
    started[stream].on('data', (chunk: Buffer) => {
      if (read === '') {
        started[stream].pause();
        setTimeout(() => started[stream].resume(), SLOW_MS);
      }
      read += chunk.toString();
    });
    const [code] = (await exited) as [number | null];
    return { read, code };
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-slow-reader-'));
  });

  afterEach(async () => {
    child?.kill('SIGKILL');
    child = undefined;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    [0, []],
    [2, ['--detailed-exitcode']],
  ])('writes the whole plan before it exits %i', async (expected, flags) => {
    await configure(`resource "local_file" "a" {\n  path    = "./a.txt"\n  content = "${'x'.repeat(LONG)}"\n}\n`);
    await clayOutput(dir, 'init');

    const { read, code } = await readSlowly('stdout', 'plan', ...flags);

    expect(longIn(read)).toBe(LONG);
    expect(read.includes('Plan: 1 to add')).toBe(true);
    expect(code).toBe(expected);
  });

  it.each([
    ['init'],
    ['validate'],
    ['plan'],
    ['apply', '--yes'],
    ['destroy', '--yes'],
    ['output'],
    ['state', 'list'],
    ['state', 'show', 'local_file.a'],
    ['state', 'pull'],
    ['state', 'mv', 'local_file.a', 'local_file.b'],
    ['state', 'rm', 'local_file.a'],
    ['workspace', 'list'],
    ['force-unlock', 'id'],
  ])('writes the whole error before %s %s exits 1', async (...args: string[]) => {
    // The message has the word whole, while a long line is cut.
    await configure(`${'x'.repeat(LONG)} {}\n`);

    const { read, code } = await readSlowly('stderr', ...args);

    expect(longIn(read)).toBe(LONG);
    expect(code).toBe(1);
  });

  it.each([
    ['a command that is not there', []],
    ['an option of a command', ['plan', '--parallelism']],
    ['an option of a command in a command', ['state', 'rm', '--lock-timeout']],
  ])('writes the whole refusal of %s before it exits 1', async (_title, args) => {
    // Linux takes no longer argument.
    const length = 130_000;

    const { read, code } = await readSlowly('stderr', ...args, 'x'.repeat(length));

    expect(longIn(read)).toBe(length);
    expect(code).toBe(1);
  });

  it('exits 1 where a package took over what writes the output', async () => {
    await configure('clay {\n  providers = { cloud = "clay-cloud" }\n}\n');
    await installPackage(dir, 'clay-cloud', "console.error('loaded'); process.stderr.write = () => true; throw new Error('broken');");

    await expect(clayOutput(dir, 'validate')).rejects.toMatchObject({ code: 1, stderr: 'loaded\n' });
  });
});
