import { parseState } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HttpStateServer } from '../../../../../tests/httpStateServer';
import { clayOutput, failureIn, runIn, startIn } from '../helpers';

const UNSAVED = 'clay.state.json.unsaved';
const REFUSED = { status: 403 };
/** Answered as the server does by itself. */
const TAKEN = { until: Promise.resolve() };

/** An answer given once it is let go. */
function heldAnswer() {
  let letGo!: () => void;
  const until = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  return { until, letGo };
}

/** A file made after what `after` names. */
const made = (name: string, after?: string) =>
  `resource "local_file" "${name}" {\n  path    = "${name}.txt"\n  content = sensitive("secret-${name}")\n${after === undefined ? '' : `  depends_on = [local_file.${after}]\n`}}\n`;

describe('a state its backend does not take during an apply', () => {
  let dir: string;
  let server: HttpStateServer;

  const file = (name: string) => path.join(dir, name);
  const exists = (name: string) =>
    fs.access(file(name)).then(
      () => true,
      () => false
    );
  const configure = (resources: string, ...more: string[]) =>
    fs.writeFile(
      file('main.clay'),
      `clay {\n  backend "http" {\n    address      = "${server.url}/state"\n    lock_address = "${server.url}/lock"\n${more.map((line) => `    ${line}\n`).join('')}  }\n}\n${resources}`,
      'utf8'
    );
  const keptIn = async (name: string) => Object.keys(parseState(await fs.readFile(file(name), 'utf8'), name).resources);
  const onServer = () => Object.keys(parseState(server.state!, 'the server').resources);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unsaved-'));
    server = await HttpStateServer.start();
  });

  afterEach(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is kept in a file, which state push puts back with nothing left to make', async () => {
    await configure(made('a') + made('b', 'a') + made('c', 'b'));
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, TAKEN, REFUSED, REFUSED);

    const { code, stdout, stderr } = await failureIn(dir, 'apply', '--yes');

    expect(code).toBe(1);
    expect(stderr).toContain(
      `What this run changed is not in the saved state: local_file.b\nThe whole state is in ${UNSAVED}, which may hold secrets.\nOnce the state can be written again, run clay state push ${UNSAVED} with CLAY_WORKSPACE=default.\n`
    );
    expect(stdout + stderr).not.toContain('secret-');
    expect(onServer()).toEqual(['local_file.a']);
    expect(await keptIn(UNSAVED)).toEqual(['local_file.a', 'local_file.b']);

    await clayOutput(dir, 'state', 'push', UNSAVED);

    expect(await exists(UNSAVED)).toBe(false);
    expect(await clayOutput(dir, 'plan')).toContain('Plan: 1 to add, 0 to change, 0 to destroy.');
  });

  it('is put back where the server had taken a write whose answer was lost', async () => {
    await configure(made('a') + made('b'), 'retry_max = 0');
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, { lost: true }, REFUSED, REFUSED);

    await failureIn(dir, 'apply', '--yes');
    expect(onServer()).toHaveLength(1);

    await clayOutput(dir, 'state', 'push', UNSAVED);

    expect(onServer()).toEqual(['local_file.a', 'local_file.b']);
  });

  it('is told where the file is left though the state was saved after all', async () => {
    const command = `sleep 1; rm ${UNSAVED} && mkdir -p ${UNSAVED}/taken`;
    await configure(`${made('a')}resource "command_exec" "b" {\n  command = "${command}"\n}\n`);
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, REFUSED);

    const { stderr } = await failureIn(dir, 'apply', '--yes');

    expect(stderr).toMatch(/The state holds all this run changed, but clay\.state\.json\.unsaved could not be removed, so remove it: /);
    expect(stderr).not.toContain('not in the saved state');
    expect(onServer()).toEqual(['command_exec.b', 'local_file.a']);
  });

  it('names the file that holds the earlier state where a later one could not be kept', async () => {
    const command = `sleep 1; rm ${UNSAVED} && mkdir -p ${UNSAVED}/taken`;
    await configure(`${made('a')}resource "command_exec" "b" {\n  command = "${command}"\n}\n`);
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, REFUSED, REFUSED, REFUSED);

    const { stderr } = await failureIn(dir, 'apply', '--yes');

    expect(stderr).toMatch(/not in the saved state: local_file\.a, command_exec\.b\nThe whole state could not be kept in clay\.state\.json\.unsaved either: /);
    expect(stderr).toContain(`The state from earlier in this run is in ${UNSAVED}, which may hold secrets.\n`);
  });

  it.skipIf(process.platform === 'win32')('is read by its owner alone', async () => {
    await configure(made('a'));
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, REFUSED, REFUSED);

    await failureIn(dir, 'apply', '--yes');

    const { mode } = await fs.stat(file(UNSAVED));
    expect(mode & 0o777).toBe(0o600);
  });

  it('keeps every object made at the same time', async () => {
    await configure(made('a') + made('b') + made('c'));
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, REFUSED, REFUSED, REFUSED, REFUSED);

    const { stderr } = await failureIn(dir, 'apply', '--yes');

    const [, named] = /not in the saved state: (.*)/.exec(stderr)!;
    expect(named.split(', ').sort()).toEqual(['local_file.a', 'local_file.b', 'local_file.c']);
    expect(await keptIn(UNSAVED)).toEqual(['local_file.a', 'local_file.b', 'local_file.c']);
  });

  it('names an object destroy removed', async () => {
    await configure(made('a'));
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    server.override('POST /state', TAKEN, REFUSED, REFUSED);

    const { stderr } = await failureIn(dir, 'destroy', '--yes');

    expect(stderr).toContain('What this run changed is not in the saved state: local_file.a\n');
    expect(await keptIn(UNSAVED)).toEqual([]);
  });

  it('is kept at once, and removed where the last write of the run holds it', async () => {
    await configure(made('a'));
    await clayOutput(dir, 'init');
    const { until, letGo } = heldAnswer();
    server.override('POST /state', TAKEN, REFUSED, { until });

    const { ended } = startIn(dir, ['apply', '--yes']);
    // The last write waits for its answer, so a run killed now has the file.
    await expect.poll(() => server.received.filter(({ method }) => method === 'POST').length, { timeout: 10_000 }).toBe(4);
    expect(await keptIn(UNSAVED)).toEqual(['local_file.a']);
    letGo();

    const { stderr } = await ended;
    expect(stderr).not.toContain('not in the saved state');
    expect(await exists(UNSAVED)).toBe(false);
    expect(onServer()).toEqual(['local_file.a']);
  });

  it('is told where the file cannot be written either, with the objects named and no secret shown', async () => {
    await configure(`resource "command_exec" "a" {\n  command = "mkdir -p ${UNSAVED}/taken # \${sensitive("secret-a")}"\n}\n`);
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, REFUSED, REFUSED);

    const { stdout, stderr } = await failureIn(dir, 'apply', '--yes');

    expect(stderr).toMatch(/What this run changed is not in the saved state: command_exec\.a\nThe whole state could not be kept in clay\.state\.json\.unsaved either: E[A-Z]+: /);
    expect(stderr).toContain('Apply failed: POST ');
    expect(stderr).not.toContain('clay state push');
    expect(stdout + stderr).not.toContain('secret-');
  });

  it('does not say an interrupted run is in the state', async () => {
    await configure('resource "command_exec" "stops" {\n  command = "kill -INT $PPID; sleep 1; exit 1"\n}\n');
    await clayOutput(dir, 'init');
    server.override('POST /state', TAKEN, REFUSED, REFUSED);

    const { code, stderr } = await failureIn(dir, 'apply', '--yes');

    expect(code).toBe(130);
    expect(stderr).toContain('What this run changed is not in the saved state: command_exec.stops\n');
    expect(stderr).toContain('Apply interrupted.');
    expect(stderr).not.toContain('What finished is in the state');
  });

  it('leaves no file where nothing was changed yet', async () => {
    await configure(made('a'));
    await clayOutput(dir, 'init');
    server.override('POST /state', REFUSED, REFUSED);

    await failureIn(dir, 'apply', '--yes');

    expect(await exists(UNSAVED)).toBe(false);
    expect(await exists('a.txt')).toBe(false);
  });
});

describe('a state on this disk that cannot be written', () => {
  let dir: string;

  const inDev = (...args: string[]) => runIn(dir, args, { ...process.env, CLAY_WORKSPACE: 'dev' });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unsaved-local-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is not kept twice where the journal holds the run', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), `resource "command_exec" "a" {\n  command = "mkdir clay.state.json.tmp"\n}\n`, 'utf8');

    const { stderr } = await failureIn(dir, 'apply', '--yes');

    expect(stderr).toContain('EISDIR');
    expect(stderr).not.toContain('not in the saved state');
    expect(await fs.readdir(dir)).not.toContain(UNSAVED);
  });

  // Root writes to a file no one may write to.
  it.skipIf(process.getuid?.() === 0)('is kept in a file named after its workspace where the journal cannot be written either', async () => {
    const at = 'clay.workspaces/dev/clay.state.json';
    const command = `touch ${at}.journal && chmod 444 ${at}.journal && mkdir ${at}.tmp`;
    await clayOutput(dir, 'workspace', 'new', 'dev');
    await fs.writeFile(path.join(dir, 'main.clay'), `resource "command_exec" "a" {\n  command = "${command}"\n}\n`, 'utf8');

    const { code, stderr } = await inDev('apply', '--yes');

    expect(code).toBe(1);
    expect(stderr).toContain('What this run changed is not in the saved state: command_exec.a\n');
    const name = 'clay.state.json.dev.unsaved';
    expect(stderr).toContain(`run clay state push ${name} with CLAY_WORKSPACE=dev`);

    await fs.rm(path.join(dir, `${at}.journal`), { force: true });
    await fs.rm(path.join(dir, `${at}.tmp`), { recursive: true });
    expect(await inDev('state', 'push', name)).toMatchObject({ code: 0 });
    expect(await inDev('state', 'list')).toMatchObject({ stdout: 'command_exec.a\n' });
  });
});
