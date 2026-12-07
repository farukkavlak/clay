import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { APART_MS, clay, clayOutput } from '../helpers';

/** A package that runs `load` as it loads, has `more` beside its calls, and whose calls run the rest, with `later` to run code outside any of them. */
const providerPackage = ({ load = '', create = '', plan = '', validate = '', read = '', more = '' }) => `
${load}
const later = (run, ms = 100) => setTimeout(run, ms);
const ended = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
module.exports = (kit) => {
  const schema = { size: { type: kit.types.number, required: true }, id: { type: kit.types.string, computed: true, kept: true } };
  return {
    name: 'cloud',
    resources: ['cloud_disk'],
    dataSources: [],
    getSchema: async () => schema,
    validate: async () => { ${validate} },
    plan: async (type, request) => { ${plan} return kit.planFromSchema(schema, request); },
    read: async (type, prior) => { ${read} return prior; },
    getDataSourceSchema: async () => ({}),
    validateDataSource: async () => {},
    readDataSource: async () => ({}),
    create: async (type, { config }) => { ${create} return { ...config, id: 'disk' }; },
    update: async (type, { prior, config }) => ({ ...prior, ...config }),
    delete: async () => {},
    ${more}
  };
};`;

const ONE = 'clay {\n  providers = { cloud = "clay-cloud" }\n}\nresource "cloud_disk" "a" {\n  size = 5\n}\n';
const TWO = `${ONE}resource "cloud_disk" "b" {\n  size       = 5\n  depends_on = [cloud_disk.a]\n}\n`;

const THROWS = "later(() => { throw new Error('the socket closed'); });";
const OUTSIDE = 'Error outside any call Clay waits for:';
const WAITING = 'Starting nothing new and waiting for what runs. Ctrl-C exits at once.';

describe('a package', () => {
  let dir: string;
  let child: ChildProcess | undefined;
  let stdout: string;
  let stderr: string;

  const file = (name: string) => path.join(dir, name);

  const install = async (config: string, calls: Parameters<typeof providerPackage>[0]) => {
    await fs.writeFile(file('main.clay'), config);
    await fs.mkdir(file('node_modules/clay-cloud'), { recursive: true });
    await fs.writeFile(file('node_modules/clay-cloud/package.json'), '{ "name": "clay-cloud", "main": "index.js" }');
    await fs.writeFile(file('node_modules/clay-cloud/index.js'), providerPackage(calls));
    await clayOutput(dir, 'init');
  };

  const start = (...args: string[]): Promise<number | null> => {
    child = spawn('node', [clay, ...args], { cwd: dir });
    child.stdout!.on('data', (chunk: Buffer) => (stdout += stripVTControlCharacters(chunk.toString())));
    child.stderr!.on('data', (chunk: Buffer) => (stderr += stripVTControlCharacters(chunk.toString())));
    return once(child, 'close').then(([code]) => code as number | null);
  };

  /** Fails once the command is gone, so a test that ended polls no more. */
  const until = async (ready: () => boolean) => {
    const watched = child!;
    while (!ready()) {
      if (watched.exitCode !== null || watched.signalCode !== null) throw new Error(`the command is gone:\n${stderr}`);
      await sleep(10);
    }
  };

  const held = () => clayOutput(dir, 'state', 'list');

  const locked = () =>
    fs.access(file('clay.state.json.lock')).then(
      () => true,
      () => false
    );

  beforeEach(async () => {
    stdout = '';
    stderr = '';
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-background-'));
  });

  afterEach(async () => {
    child?.kill('SIGKILL');
    child = undefined;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['an aggregate error with no message', "new AggregateError([new Error('eu: 503'), 'us: 504'])", 'eu: 503; us: 504'],
    ['an error with no message', 'new RangeError()', 'RangeError'],
  ])('%s of a call says what failed', async (_title, thrown, told) => {
    await install(ONE, { create: `throw ${thrown};` });

    expect(await start('apply', '--yes')).toBe(1);
    expect(stderr).toContain(`cloud_disk.a: ${told}\n`);
  });

  describe('with an error that has no message says what failed', () => {
    const SILENT = 'throw new RangeError();';
    const RENAMED = ONE.replace('"a"', '"b"');

    it('where a call for a block throws it', async () => {
      await install(ONE, { plan: SILENT });

      expect(await start('plan')).toBe(1);
      expect(stderr).toContain('Planning failed: RangeError\n\n  on main.clay line 4');
    });

    it('where a read throws it', async () => {
      await install(ONE, {});
      await clayOutput(dir, 'apply', '--yes');
      await install(ONE, { read: SILENT });

      expect(await start('plan')).toBe(1);
      expect(stderr).toContain('cloud_disk.a: RangeError\n');
    });

    it('where identifying what the plan destroys throws it', async () => {
      await install(ONE, {});
      await clayOutput(dir, 'apply', '--yes');
      await install(RENAMED, { more: `identify: async (type, values) => { if (values.id === 'disk') ${SILENT} },` });

      expect(await start('plan')).toBe(1);
      expect(stderr).toContain('cloud_disk.a: RangeError\n');
    });

    it('where configuring the provider throws it', async () => {
      await install(ONE, { more: `configure: async () => { ${SILENT} },` });

      expect(await start('plan')).toBe(1);
      expect(stderr).toContain('provider "cloud": RangeError\n');
    });
  });

  describe('with an error outside any call a command waits for', () => {
    it.each([
      ['thrown by a timer', THROWS],
      ['of a promise nothing handles', "later(() => { void Promise.reject(new Error('the socket closed')); });"],
    ])('%s lets what runs finish, records it, starts nothing more and unlocks', async (_title, fails) => {
      await install(TWO, { create: `${fails} await ended(500);` });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`${OUTSIDE} Error: the socket closed`);
      expect(stderr).toContain(path.join('node_modules', 'clay-cloud', 'index.js'));
      expect(stderr).toContain(WAITING);
      expect(await held()).toBe('cloud_disk.a\n');
      expect(await locked()).toBe(false);
    });

    it.each([
      ['an error whose stack cannot be read', "Object.defineProperty(new Error('x'), 'stack', { get() { throw new Error('y'); } })", 'an error that cannot be read'],
      ['a value that cannot be shown', "({ [Symbol.for('nodejs.util.inspect.custom')]() { throw new Error('y'); } })", 'an error that cannot be read'],
      ['a revoked proxy', '(() => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return proxy; })()', 'an error that cannot be read'],
      ['an error with a message that is no text', "Object.assign(new Error('x'), { stack: undefined, message: 5 })", 'Error'],
    ])('unlocks where %s is thrown', async (_title, thrown, told) => {
      await install(ONE, { create: `later(() => { throw ${thrown}; }); await ended(500);` });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`${OUTSIDE} ${told}\n`);
      expect(await held()).toBe('cloud_disk.a\n');
      expect(await locked()).toBe(false);
    });

    it('shows what an aggregate error holds', async () => {
      await install(ONE, { create: "later(() => { throw new AggregateError([new Error('eu: 503'), 'us: 504'], 'every region failed'); }); await ended(500);" });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`${OUTSIDE} AggregateError: every region failed`);
      expect(stderr).toContain('It holds: eu: 503; us: 504\n');
    });

    it('is told once, however often it comes', async () => {
      await install(ONE, { create: "const timer = setInterval(() => { throw 'again'; }, 20); await ended(300); clearInterval(timer);" });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr.split(`${OUTSIDE} again`)).toHaveLength(2);
      expect(await held()).toBe('cloud_disk.a\n');
    });

    it('makes an apply that finished exit 1', async () => {
      await install(ONE, { create: `${THROWS} await ended(500);` });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stdout).toContain('Apply complete!');
      expect(await locked()).toBe(false);
    });

    it('unlocks where the call it ended never answers', async () => {
      await install(ONE, { create: `${THROWS} await new Promise(() => {});` });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain('a call never ended');
      expect(await locked()).toBe(false);
    });

    it('waits for a call that goes on until a Ctrl-C, which exits at once', async () => {
      await install(ONE, { create: `${THROWS} await ended(60_000);` });
      const exited = start('apply', '--yes');

      await until(() => stderr.includes(WAITING));
      child!.kill('SIGINT');

      expect(await exited).toBe(130);
      expect(stderr).toContain('Exiting now');
    });

    it('at the question releases the lock at once', async () => {
      await install(ONE, { plan: "later(() => { throw new Error('the socket closed'); }, 1500);" });

      expect(await start('apply')).toBe(1);
      expect(stdout).toContain('Do you want to perform these actions');
      expect(stderr).toContain('Stopped. Nothing was written.');
      expect(await locked()).toBe(false);
    });

    it('after a Ctrl-C makes an apply that finished exit 1', async () => {
      // A signal awaited keeps no process running, so a timer does.
      const interrupted =
        "const running = setInterval(() => {}, 1000); const interrupted = new Promise((resolve) => process.once('SIGINT', resolve)); require('fs').writeFileSync('started', '');";
      await install(ONE, { create: `${interrupted} await interrupted; clearInterval(running); ${THROWS} await ended(500);` });
      const exited = start('apply', '--yes');

      await until(() => existsSync(file('started')));
      child!.kill('SIGINT');

      expect(await exited).toBe(1);
      expect(stderr).toContain('Interrupt received.');
      expect(stderr).toContain(`${OUTSIDE} Error: the socket closed`);
      expect(stdout).toContain('Apply complete!');
    });

    it('stops a plan at once and unlocks', async () => {
      await install(ONE, { plan: `${THROWS} await ended(60_000);` });

      expect(await start('plan', '--detailed-exitcode')).toBe(1);
      expect(stderr).toContain('Stopped. Nothing was written.');
      expect(await locked()).toBe(false);
    });

    it('ends a validate, which takes no lock', async () => {
      await install(ONE, { validate: `${THROWS} await ended(60_000);` });

      expect(await start('validate')).toBe(1);
      expect(stderr).toContain(`${OUTSIDE} Error: the socket closed`);
      expect(stdout).not.toContain('Configuration is valid.');
    });
  });

  describe('that calls process.chdir', () => {
    const CHDIR = 'process.chdir was called, and a package cannot change the directory a command runs in';

    it('as it loads fails the command', async () => {
      await install(ONE, { load: "process.chdir(require('node:os').tmpdir());" });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`package "clay-cloud" failed to load: ${CHDIR}`);
      expect(await locked()).toBe(false);
    });

    it('fails the call it does so in', async () => {
      await install(ONE, { create: "process.chdir('/');" });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`cloud_disk.a: ${CHDIR}`);
      expect(await held()).toContain('No resources');
    });
  });

  describe('that calls process.exit', () => {
    const EXIT = 'process.exit was called, and a package cannot end a command';

    it.each([
      ['process.exit', 'process.exit(0);'],
      ['exit taken from process as it loads', 'exit(0);'],
    ])('fails the call it does so in: %s', async (_title, exits) => {
      await install(TWO, { load: "const { exit } = require('node:process');", create: exits });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`cloud_disk.a: ${EXIT}`);
      expect(await held()).toContain('No resources');
      expect(await locked()).toBe(false);
    });

    it('from a timer lets what runs finish, records it, starts nothing more and unlocks', async () => {
      await install(TWO, { create: 'later(() => process.exit(0)); await ended(500);' });

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`${OUTSIDE} Error: ${EXIT}`);
      expect(await held()).toBe('cloud_disk.a\n');
      expect(await locked()).toBe(false);
    });

    it.each([['validate'], ['plan'], ['apply']])('as it loads fails %s', async (command) => {
      await install(ONE, { load: 'process.exit(0);' });

      expect(await start(command)).toBe(1);
      expect(stderr).toContain(`package "clay-cloud" failed to load: ${EXIT}`);
      expect(stderr).toContain('on main.clay line 2:');
      expect(await locked()).toBe(false);
    });

    it('where it hears of an error outside any call does not end the command', async () => {
      await install(ONE, { load: "process.on('uncaughtException', () => process.exit(1));", create: `${THROWS} await ended(500);` });

      expect(await start('apply', '--yes')).toBe(1);
      expect(await held()).toBe('cloud_disk.a\n');
      expect(await locked()).toBe(false);
    });

    it('where it hears of a rejection nothing handles does not end the command', async () => {
      const rejects = "later(() => { void Promise.reject(new Error('the socket closed')); });";
      await install(ONE, { load: "process.on('unhandledRejection', () => process.exit(1));", create: `${rejects} await ended(500);` });

      expect(await start('apply', '--yes')).toBe(1);
      expect(await held()).toBe('cloud_disk.a\n');
      expect(await locked()).toBe(false);
    });

    it('where it hears of a Ctrl-C leaves the first to stop the command, and the second to end it', async () => {
      await install(ONE, { load: "process.on('SIGINT', () => process.exit(1));", create: "require('fs').writeFileSync('started', ''); await ended(60_000);" });
      const exited = start('apply', '--yes');

      await until(() => existsSync(file('started')));
      child!.kill('SIGINT');
      await until(() => stderr.includes('Interrupt received. Starting nothing new'));
      await sleep(APART_MS);
      child!.kill('SIGINT');

      expect(await exited).toBe(130);
      expect(stderr).toContain('Exiting now');
    });

    it('as the process exits cannot keep a second Ctrl-C from ending the command', async () => {
      await install(ONE, { load: "process.on('exit', () => process.exit(0));", create: "require('fs').writeFileSync('started', ''); await ended(60_000);" });
      const exited = start('apply', '--yes');

      await until(() => existsSync(file('started')));
      child!.kill('SIGINT');
      await until(() => stderr.includes('Interrupt received. Starting nothing new'));
      await sleep(APART_MS);
      child!.kill('SIGINT');

      expect(await exited).toBe(130);
    });

    it('beside another package fails the call, and the command exits as any that failed', async () => {
      await install(ONE, { create: 'process.exit(0);' });
      await fs.cp(file('node_modules/clay-cloud'), file('node_modules/clay-other'), { recursive: true });
      const other = providerPackage({}).replaceAll('cloud', 'other');
      await fs.writeFile(file('node_modules/clay-other/index.js'), other);
      await fs.writeFile(file('main.clay'), ONE.replace('cloud = "clay-cloud"', 'cloud = "clay-cloud", other = "clay-other"'));

      expect(await start('apply', '--yes')).toBe(1);
      expect(stderr).toContain(`cloud_disk.a: ${EXIT}`);
      expect(stderr).not.toContain(OUTSIDE);
      expect(await locked()).toBe(false);
    });
  });

  describe('that leaves something open', () => {
    const TIMER = 'setInterval(() => {}, 1000);';
    const SOCKET = "require('node:net').createServer().listen(0);";
    const INPUT = 'process.stdin.resume();';

    it.each([
      ['a timer as it loads', 'validate', { load: TIMER }],
      ['a timer as it loads', 'plan', { load: TIMER }],
      ['a timer as it loads', 'apply --yes', { load: TIMER }],
      ['a timer as it loads', 'destroy --yes', { load: TIMER }],
      ['a timer in a call', 'validate', { validate: TIMER }],
      ['a socket as it loads', 'validate', { load: SOCKET }],
      ['a socket in a call', 'apply --yes', { create: SOCKET }],
      ['the input', 'validate', { load: INPUT }],
    ])('%s, lets %s exit once it is done', async (_title, command, calls) => {
      await install(ONE, calls);

      expect(await start(...command.split(' '))).toBe(0);
      expect(await locked()).toBe(false);
    });

    it('is not waited for, and what the run made is in the state', async () => {
      await install(ONE, { create: TIMER });

      expect(await start('apply', '--yes')).toBe(0);
      expect(stdout).toContain('Apply complete!');
      expect(await held()).toBe('cloud_disk.a\n');
    });
  });
});
