import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HttpStateServer } from '../../../../../tests/httpStateServer';
import { clay, clayOutput } from '../helpers';

const FILE = 'resource "local_file" "f" {\n  path    = "f.txt"\n  content = "x"\n}\n';
const gone = { id: 'left-by-a-dead-run', operation: 'apply', who: 'someone', host: 'elsewhere', pid: 4242, created: '2026-11-13T10:00:00.000Z' };

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

describe('clay force-unlock', () => {
  let dir: string;

  const lockPath = () => path.join(dir, 'clay.state.json.lock');
  const runWith = async (env: NodeJS.ProcessEnv, ...args: string[]): Promise<Ran> => {
    try {
      const { stdout, stderr } = await promisify(execFile)('node', [clay, ...args], { cwd: dir, env: { ...process.env, ...env } });
      return { code: 0, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) };
    } catch (error) {
      const failed = error as Ran;
      return { code: failed.code, stdout: stripVTControlCharacters(failed.stdout), stderr: stripVTControlCharacters(failed.stderr) };
    }
  };

  const run = (...args: string[]) => runWith({}, ...args);
  /** Runs the command the refusal names, as it names it. */
  const runAsTold = (refused: Ran) => {
    const told = /run clay (?<command>force-unlock \S+) with CLAY_WORKSPACE=(?<workspace>\S+)/.exec(refused.stderr)?.groups;
    if (told === undefined) throw new Error(`no command is named:\n${refused.stderr}`);

    return runWith({ CLAY_WORKSPACE: told.workspace }, ...told.command.split(' '));
  };
  const workspaceLock = (name: string) => path.join(dir, 'clay.workspaces', name, 'clay.state.json.lock');

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'clay-force-unlock-')));
    await fs.writeFile(path.join(dir, 'main.clay'), FILE, 'utf8');
    await clayOutput(dir, 'init');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('releases the lock a refused plan names, so the next plan runs', async () => {
    await fs.writeFile(lockPath(), JSON.stringify(gone));
    const refused = await run('plan');
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`If that run is gone, run clay force-unlock ${gone.id}`);

    const released = await run('force-unlock', gone.id);

    expect(released).toEqual({ code: 0, stdout: `Released lock ${gone.id} on ${path.join(dir, 'clay.state.json')}\n`, stderr: '' });
    await expect(fs.access(lockPath())).rejects.toThrow(/ENOENT/);
    const next = await run('plan');
    expect(next.code).toBe(0);
  });

  it('leaves a lock with another id in place and exits 1', async () => {
    await fs.writeFile(lockPath(), JSON.stringify(gone));

    const ran = await run('force-unlock', 'another');

    expect(ran.code).toBe(1);
    expect(ran.stderr.trim()).toBe(`Error releasing the lock: ${lockPath()} holds lock ${gone.id}, not another, so it is left in place`);
    expect(JSON.parse(await fs.readFile(lockPath(), 'utf8'))).toEqual(gone);
  });

  it('says no lock is held where none is and exits 1', async () => {
    const ran = await run('force-unlock', gone.id);

    expect(ran.code).toBe(1);
    expect(ran.stderr.trim()).toBe(`Error releasing the lock: No lock is held at ${lockPath()}`);
  });

  it('refuses a run with no id', async () => {
    const ran = await run('force-unlock');

    expect(ran.code).toBe(1);
    expect(ran.stderr).toContain("missing required argument 'id'");
  });

  describe('named where a command is refused', () => {
    it('releases the lock a killed workspace new left, so the workspace can be made', async () => {
      await fs.mkdir(path.dirname(workspaceLock('dev')), { recursive: true });
      await fs.writeFile(workspaceLock('dev'), JSON.stringify(gone));
      const refused = await run('workspace', 'new', 'dev');
      expect(refused.code).toBe(1);

      const released = await runAsTold(refused);

      expect(released).toEqual({ code: 0, stdout: `Released lock ${gone.id} on ${path.join(path.dirname(workspaceLock('dev')), 'clay.state.json')}\n`, stderr: '' });
      await expect(fs.access(path.join(dir, 'clay.workspaces'))).rejects.toThrow(/ENOENT/);
      const made = await run('workspace', 'new', 'dev');
      expect(made.code).toBe(0);
    });

    it('releases the lock of a workspace that is not selected', async () => {
      await run('workspace', 'new', 'dev');
      await run('workspace', 'select', 'default');
      await fs.writeFile(workspaceLock('dev'), JSON.stringify(gone));

      const released = await runAsTold(await run('workspace', 'delete', 'dev'));

      expect(released.code).toBe(0);
      const deleted = await run('workspace', 'delete', 'dev');
      expect(deleted.code).toBe(0);
    });

    it('releases the lock of the default workspace, which init takes while another is selected', async () => {
      await run('workspace', 'new', 'dev');
      await fs.writeFile(lockPath(), JSON.stringify(gone));

      const released = await runAsTold(await run('init'));

      expect(released.code).toBe(0);
      const taken = await run('init');
      expect(taken.code).toBe(0);
    });
  });

  it('says no lock is held where the workspace does not exist', async () => {
    const ran = await runWith({ CLAY_WORKSPACE: 'nope' }, 'force-unlock', gone.id);

    expect(ran.code).toBe(1);
    expect(ran.stderr.trim()).toBe(`Error releasing the lock: No lock is held at ${workspaceLock('nope')}`);
  });

  describe('on an HTTP server', () => {
    let server: HttpStateServer;

    beforeEach(async () => {
      server = await HttpStateServer.start();
      const backend = `clay {\n  backend "http" {\n    address      = "${server.url}/state"\n    lock_address = "${server.url}/lock"\n    retry_max    = 0\n  }\n}\n`;
      await fs.writeFile(path.join(dir, 'main.clay'), backend + FILE, 'utf8');
      await clayOutput(dir, 'init', '--yes');
    });

    afterEach(async () => {
      await server.stop();
    });

    it('releases the lock the server names', async () => {
      server.lock = JSON.stringify(gone);

      const ran = await run('force-unlock', gone.id);

      expect(ran).toEqual({ code: 0, stdout: `Released lock ${gone.id} on ${server.url}/state\n`, stderr: '' });
      expect(server.lock).toBeUndefined();
    });
  });
});
