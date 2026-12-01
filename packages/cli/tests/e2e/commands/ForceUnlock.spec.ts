import { ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HttpStateServer } from '../../../../../tests/httpStateServer';
import { clay, clayOutput } from '../helpers';

const FILE = 'resource "local_file" "f" {\n  path    = "f.txt"\n  content = "x"\n}\n';
const local = (file: string) => `clay {\n  backend "local" {\n    path = "${file}"\n  }\n}\n`;
const http = (url: string) => `clay {\n  backend "http" {\n    address      = "${url}/state"\n    lock_address = "${url}/lock"\n    retry_max    = 0\n  }\n}\n`;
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
    const told = /run clay (?<command>force-unlock \S+)(?: with CLAY_WORKSPACE=(?<workspace>\S+))?$/m.exec(refused.stderr)?.groups;
    if (told === undefined) throw new Error(`no command is named:\n${refused.stderr}`);

    return runWith(told.workspace === undefined ? {} : { CLAY_WORKSPACE: told.workspace }, ...told.command.split(' '));
  };
  const moved = () => path.join(dir, 'moved.json');
  const movedLock = () => `${moved()}.lock`;
  const configure = (backend: string) => fs.writeFile(path.join(dir, 'main.clay'), backend + FILE, 'utf8');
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
      await configure(http(server.url));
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

    it('asks the server once where init took what the configuration names', async () => {
      const before = server.received.length;

      const ran = await run('force-unlock', gone.id);

      expect(ran.code).toBe(1);
      expect(server.received.slice(before).map(({ method }) => method)).toEqual(['LOCK', 'UNLOCK']);
    });

    it('releases it while a workspace the server does not keep is selected', async () => {
      server.lock = JSON.stringify(gone);

      const ran = await runWith({ CLAY_WORKSPACE: 'dev' }, 'force-unlock', gone.id);

      expect(ran.code).toBe(0);
      expect(server.lock).toBeUndefined();
    });
  });

  describe('where the configuration names another place than init took', () => {
    let server: HttpStateServer;
    let child: ChildProcess | undefined;

    /** Kills an init at its question, where it holds every lock it takes. */
    const initKilledAtQuestion = async () => {
      child = spawn('node', [clay, 'init'], { cwd: dir });
      const closed = once(child, 'close');
      let printed = '';
      await new Promise<void>((resolve, reject) => {
        child!.stdout!.on('data', (chunk: Buffer) => {
          printed += chunk.toString();
          if (printed.includes('Only "yes" is accepted')) resolve();
        });
        child!.once('close', () => reject(new Error(`the init is gone:\n${printed}`)));
      });
      child.kill('SIGKILL');
      await closed;
    };

    beforeEach(async () => {
      server = await HttpStateServer.start();
    });

    afterEach(async () => {
      child?.kill('SIGKILL');
      child = undefined;
      await server.stop();
    });

    it('releases the lock a killed first init left there', async () => {
      await fs.rm(path.join(dir, 'clay.state.json'));
      await configure(local('moved.json'));
      await fs.writeFile(movedLock(), JSON.stringify(gone));

      const released = await runAsTold(await run('init'));

      expect(released).toEqual({ code: 0, stdout: `Released lock ${gone.id} on ${moved()}\n`, stderr: '' });
      const taken = await run('init');
      expect(taken.code).toBe(0);
    });

    it('releases the lock left at the old place', async () => {
      await configure(local('moved.json'));
      await fs.writeFile(lockPath(), JSON.stringify(gone));

      const released = await runAsTold(await run('init', '--yes'));

      expect(released).toEqual({ code: 0, stdout: `Released lock ${gone.id} on ${path.join(dir, 'clay.state.json')}\n`, stderr: '' });
      const taken = await run('init', '--yes');
      expect(taken.code).toBe(0);
    });

    it('releases every lock a killed init left as it moved workspaces', async () => {
      await run('workspace', 'new', 'dev');
      await configure(local('elsewhere/moved.json'));
      await fs.mkdir(path.join(dir, 'elsewhere'));
      await initKilledAtQuestion();

      const released: Ran[] = [];
      let tried = await run('init', '--yes');
      while (tried.code !== 0 && released.length < 4) {
        released.push(await runAsTold(tried));
        tried = await run('init', '--yes');
      }

      expect(released.map(({ code }) => code)).toEqual([0, 0, 0, 0]);
      expect(tried.code).toBe(0);
    }, 60_000);

    it('releases the lock at the old place while another lock is held at the new one', async () => {
      await configure(local('moved.json'));
      await fs.writeFile(lockPath(), JSON.stringify(gone));
      await fs.writeFile(movedLock(), JSON.stringify({ ...gone, id: 'held' }));

      const ran = await run('force-unlock', gone.id);

      expect(ran).toEqual({ code: 0, stdout: `Released lock ${gone.id} on ${path.join(dir, 'clay.state.json')}\n`, stderr: '' });
      expect(JSON.parse(await fs.readFile(movedLock(), 'utf8'))).toMatchObject({ id: 'held' });
    });

    it('releases the lock of a workspace at the old place, where the new one keeps one state', async () => {
      await run('workspace', 'new', 'dev');
      await configure(http(server.url));
      await fs.writeFile(workspaceLock('dev'), JSON.stringify(gone));

      const ran = await run('force-unlock', gone.id);

      expect(ran.code).toBe(0);
      expect(ran.stderr).toBe('');
      await expect(fs.access(workspaceLock('dev'))).rejects.toThrow(/ENOENT/);
    });

    it('releases the lock at the old place where the new one fails, says why and exits 1', async () => {
      await configure(http(server.url));
      await fs.writeFile(lockPath(), JSON.stringify(gone));
      server.override('LOCK /lock', { status: 500, body: '' });

      const ran = await run('force-unlock', gone.id);

      expect(ran.code).toBe(1);
      expect(ran.stdout).toBe(`Released lock ${gone.id} on ${path.join(dir, 'clay.state.json')}\n`);
      expect(ran.stderr).toContain('Looking for it where the configuration keeps the state failed: ');
      expect(ran.stderr).toContain('500');
      await expect(fs.access(lockPath())).rejects.toThrow(/ENOENT/);
    });

    it('says what each place holds where neither holds the lock, and exits 1', async () => {
      await configure(local('moved.json'));
      await fs.writeFile(lockPath(), JSON.stringify({ ...gone, id: 'held' }));

      const ran = await run('force-unlock', gone.id);

      expect(ran.code).toBe(1);
      expect(ran.stderr.trim()).toBe(`Error releasing the lock: No lock is held at ${movedLock()}\n\n${lockPath()} holds lock held, not ${gone.id}, so it is left in place`);
      await expect(fs.access(lockPath())).resolves.toBeUndefined();
    });

    it('says what is wrong with the record of the old place beside what the new one holds', async () => {
      const record = path.join(dir, '.clay', 'backend.json');
      await fs.mkdir(path.dirname(record), { recursive: true });
      await fs.writeFile(record, '{}');

      const ran = await run('force-unlock', gone.id);

      expect(ran.code).toBe(1);
      expect(ran.stderr.trim()).toBe(`Error releasing the lock: No lock is held at ${lockPath()}\n\n${record} is not what \`clay init\` writes; remove it and run \`clay init\``);
    });

    it('says it once where only a setting differs', async () => {
      await configure(http(server.url));
      await clayOutput(dir, 'init', '--yes');
      await configure(http(server.url).replace('retry_max    = 0', 'retry_max    = 1'));

      const ran = await run('force-unlock', gone.id);

      expect(ran.code).toBe(1);
      expect(ran.stderr.trim()).toBe(`Error releasing the lock: No lock is held at ${server.url}/lock`);
    });
  });
});
