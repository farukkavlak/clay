import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HttpStateServer } from '../../../../../tests/httpStateServer';
import { APART_MS, clay, clayOutput } from '../helpers';

const FILE = 'resource "local_file" "f" {\n  path    = "f.txt"\n  content = "x"\n}\n';
const FINISHING = 'Interrupt received. Finishing what was started and releasing the lock';
const LEFT = 'Exiting now: the lock may be left.';
const STOPPED = 'Interrupted. Nothing was written.';
const RELEASING = 'Interrupt received. Making sure no lock is left';

/** A wait, and the function that ends it. */
function gate(): { opened: Promise<void>; goOn: () => void } {
  let goOn: (() => void) | undefined;
  const opened = new Promise<void>((resolve) => {
    goOn = resolve;
  });
  return { opened, goOn: () => goOn?.() };
}

/** The server holds one request until the test lets it go on, so each Ctrl-C comes while the command waits for that answer. */
describe('Ctrl-C while a command holds the lock', () => {
  let dir: string;
  let server: HttpStateServer;
  let child: ChildProcess | undefined;
  let stdout: string;
  let stderr: string;
  let exited: Promise<number | null>;

  const seen = (request: string) => server.received.filter(({ method, path: at }) => `${method} ${at}` === request).length;

  /** Waits until `ready`, and fails once the command is gone, so a test that ended polls no more. */
  const until = async (ready: () => boolean) => {
    const watched = child!;
    while (!ready()) {
      if (watched.exitCode !== null || watched.signalCode !== null) throw new Error(`the command is gone:\n${stderr}`);
      await sleep(10);
    }
  };

  const printed = (text: string) => until(() => stderr.includes(text));

  /** Waits for what the last Ctrl-C printed, then until another one counts. */
  const answered = async (text: string) => {
    await printed(text);
    await sleep(APART_MS);
  };

  /** Starts the command and returns once the server has the request it will hold; the function given back lets it go on. */
  const heldAt = async (request: string, ...args: string[]): Promise<() => void> => {
    const { opened, goOn } = gate();
    server.override(request, { until: opened });
    const before = seen(request);

    child = spawn('node', [clay, ...args], { cwd: dir });
    child.stdout!.on('data', (chunk: Buffer) => (stdout += stripVTControlCharacters(chunk.toString())));
    child.stderr!.on('data', (chunk: Buffer) => (stderr += stripVTControlCharacters(chunk.toString())));
    exited = once(child, 'close').then(([code]) => code as number | null);
    await until(() => seen(request) > before);
    return goOn;
  };

  const ctrlC = () => child!.kill('SIGINT');

  beforeEach(async () => {
    stdout = '';
    stderr = '';
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-interrupt-lock-'));
    server = await HttpStateServer.start();
    const backend = `clay {\n  backend "http" {\n    address      = "${server.url}/state"\n    lock_address = "${server.url}/lock"\n    retry_max    = 0\n  }\n}\n`;
    await fs.writeFile(path.join(dir, 'main.clay'), backend + FILE, 'utf8');
  });

  afterEach(async () => {
    child?.kill('SIGKILL');
    child = undefined;
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('a plan stopped by one goes on releasing the lock on a second', async () => {
    await clayOutput(dir, 'init');
    const { opened, goOn } = gate();
    await heldAt('GET /state', 'plan');
    server.override('UNLOCK /lock', { until: opened });

    ctrlC();
    await answered(STOPPED);
    ctrlC();
    await answered(RELEASING);
    goOn();

    expect(await exited).toBe(130);
    expect(server.lock).toBeUndefined();
  });

  it('a plan stopped by one exits at once on a third, and says the lock is left', async () => {
    await clayOutput(dir, 'init');
    await heldAt('GET /state', 'plan');
    server.override('UNLOCK /lock', { hang: true });

    ctrlC();
    await answered(STOPPED);
    ctrlC();
    await answered(RELEASING);
    ctrlC();

    expect(await exited).toBe(130);
    expect(stderr).toContain(LEFT);
    expect(server.lock).toBeDefined();
  });

  it.each([
    ['plan', ['plan'], 'Plan: 1 to add'],
    ['apply', ['apply', '--yes'], 'Apply complete!'],
    ['state rm', ['state', 'rm', 'local_file.f'], 'Successfully removed resource.'],
    ['state mv', ['state', 'mv', 'local_file.f', 'local_file.g'], 'Successfully moved resource.'],
  ])('%s that is done still releases it and exits 0', async (_title, args, done) => {
    await clayOutput(dir, 'init');
    if (args[0] === 'state') await clayOutput(dir, 'apply', '--yes');
    const goOn = await heldAt('UNLOCK /lock', ...args);

    ctrlC();
    await printed(FINISHING);
    goOn();

    expect(await exited).toBe(0);
    expect(stdout).toContain(done);
    expect(server.lock).toBeUndefined();
  });

  it('init finishes the state it writes and releases the lock', async () => {
    const goOn = await heldAt('POST /state', 'init');

    ctrlC();
    await printed(FINISHING);
    goOn();

    expect(await exited).toBe(0);
    expect(stdout).toContain('Clay initialized successfully');
    expect(server.state).toBeDefined();
    expect(server.lock).toBeUndefined();
  });

  it('state rm exits at once on a second while it writes, and says the lock is left', async () => {
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    await heldAt('POST /state', 'state', 'rm', 'local_file.f');

    ctrlC();
    await answered(FINISHING);
    ctrlC();

    expect(await exited).toBe(130);
    expect(stderr).toContain('Exiting now: what was running may be missing from the state, and the lock may be left.');
    expect(server.lock).toBeDefined();
  });

  it('a plan whose work ends during the release still answers the next ones', async () => {
    await clayOutput(dir, 'init');
    const goOn = await heldAt('GET /state', 'plan');
    server.override('UNLOCK /lock', { hang: true });

    ctrlC();
    await answered(STOPPED);
    goOn();
    // Time for the plan to end on the answer it got.
    await sleep(300);
    ctrlC();
    await answered(RELEASING);
    ctrlC();

    expect(await exited).toBe(130);
    expect(stderr).toContain(LEFT);
  });

  it('an apply that finished what ran exits at once on a second while it releases the lock', async () => {
    await fs.appendFile(path.join(dir, 'main.clay'), 'resource "command_exec" "slow" {\n  command = ": > started.txt; sleep 1"\n}\n');
    await clayOutput(dir, 'init');
    server.override('UNLOCK /lock', { hang: true });
    child = spawn('node', [clay, 'apply', '--yes'], { cwd: dir });
    child.stderr!.on('data', (chunk: Buffer) => (stderr += stripVTControlCharacters(chunk.toString())));
    child.stdout!.resume();
    exited = once(child, 'close').then(([code]) => code as number | null);
    const releases = seen('UNLOCK /lock');

    await until(() => existsSync(path.join(dir, 'started.txt')));
    ctrlC();
    await answered('Starting nothing new');
    await until(() => seen('UNLOCK /lock') > releases);
    ctrlC();

    expect(await exited).toBe(130);
    expect(stderr).toContain('Exiting now');
    expect(stderr).not.toContain(FINISHING);
  });

  it.each([
    ['init, which then asks nothing and moves nothing', 'GET /state', ['init', '--yes']],
    ['state rm, which then removes nothing', 'GET /state', ['state', 'rm', 'local_file.f']],
  ])('stops %s, while it reads', async (_title, request, args) => {
    if (args[0] === 'init') {
      const configured = await fs.readFile(path.join(dir, 'main.clay'), 'utf8');
      await fs.writeFile(path.join(dir, 'main.clay'), FILE);
      await clayOutput(dir, 'init');
      await clayOutput(dir, 'apply', '--yes');
      await fs.writeFile(path.join(dir, 'main.clay'), configured);
    } else {
      await clayOutput(dir, 'init');
      await clayOutput(dir, 'apply', '--yes');
    }
    const before = server.state;
    // The check of an init reads the state too, before the lock.
    if (args[0] === 'init') server.override(request, { until: Promise.resolve() });
    const goOn = await heldAt(request, ...args);
    await until(() => server.lock !== undefined);

    ctrlC();
    await answered(STOPPED);
    goOn();

    expect(await exited).toBe(130);
    expect(server.state).toBe(before);
    expect(server.lock).toBeUndefined();
  });
});
