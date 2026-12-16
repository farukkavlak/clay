import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { newLockInfo } from '@clay/state';

import { clay, placeOf } from '../helpers';

/** A package in plain JavaScript that imports nothing of Clay, and keeps each text as a file under `cloud`. `over` replaces some of its calls. */
const stores = (over = '') => `(kit) => {
  const fs = require('fs');
  const at = (bucket, key) => 'cloud/' + bucket + '/' + encodeURIComponent(key);
  return {
    bucket: {
      settings: { bucket: { type: 'text', required: true } },
      open: ({ values: { bucket }, env }) => ({
        name: 'Cloud',
        place: (key) => 'cloud://' + bucket + '/' + key,
        tooLong: () => undefined,
        get: async (key) => {
          if (!fs.existsSync(at(bucket, key))) return undefined;
          const bytes = fs.readFileSync(at(bucket, key));
          return { bytes, version: 'v' + bytes.toString('hex') };
        },
        put: async (key, text) => fs.writeFileSync(at(bucket, key), text),
        putIfAbsent: async (key, text) => {
          if (fs.existsSync(at(bucket, key))) return 'present';
          fs.writeFileSync(at(bucket, key), text);
          return 'written';
        },
        delete: async (key) => fs.rmSync(at(bucket, key), { force: true }),
        deleteVersion: async (key) => {
          fs.rmSync(at(bucket, key));
          return 'deleted';
        },
        list: async function* (prefix) {
          yield fs.readdirSync('cloud/' + bucket).map((name) => ({ key: decodeURIComponent(name), size: 1 })).filter(({ key }) => key.startsWith(prefix));
        },
        ${over}
      }),
    },
  };
}`;

const CJS = { main: 'index.js' };
const ESM = { type: 'module', exports: './index.js' };

const PROVIDERS = '  providers = { cloud = "clay-cloud" }\n';
const BACKEND = '  backend "cloud" "bucket" {\n    bucket = "b"\n    key    = "s.json"\n  }\n';
const FILE = 'resource "local_file" "f" {\n  path    = "f.txt"\n  content = "x"\n}\noutput "o" {\n  value = local_file.f.content\n}\n';
const CONFIG = `clay {\n${PROVIDERS}${BACKEND}}\n${FILE}`;
const HANG = 'async () => new Promise(() => {})';

/** The place of an error and its caret, under the line that holds `needle`. */
const atOf = (config: string, needle: string) => {
  const { line, column } = placeOf(config, needle);
  return `on main.clay line ${line}:\n\n  ${line}: ${config.split('\n')[line - 1]}\n${' '.repeat(`  ${line}: `.length + column - 1)}^`;
};

describe('a state kept in a store of a package', () => {
  let dir: string;

  const write = (file: string, content: string) => fs.writeFile(path.join(dir, file), content);
  const exists = (file: string) =>
    fs.access(path.join(dir, file)).then(
      () => true,
      () => false
    );

  const install = async (code: string, manifest: object = CJS, name = 'clay-cloud') => {
    const at = path.join('node_modules', name);
    await fs.mkdir(path.join(dir, at), { recursive: true });
    await write(path.join(at, 'package.json'), JSON.stringify({ name, ...manifest }));
    await write(path.join(at, 'index.js'), code);
  };

  const installWith = (over?: string) => install(`exports.stores = ${stores(over)};`);
  const uninstall = () => fs.rm(path.join(dir, 'node_modules'), { recursive: true });

  const run = async (...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    try {
      const { stdout, stderr } = await promisify(execFile)('node', [clay, ...args], { cwd: dir });
      return { code: 0, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, stdout: stripVTControlCharacters(failed.stdout), stderr: stripVTControlCharacters(failed.stderr) };
    }
  };
  const codeOf = async (...args: string[]) => {
    const { code } = await run(...args);
    return code;
  };
  const errorOf = async (...args: string[]) => {
    const { code, stderr } = await run(...args);
    expect(code).toBe(1);
    return stderr;
  };
  const resources = async (file = 's.json', bucket = 'b') =>
    Object.keys((JSON.parse(await fs.readFile(path.join(dir, 'cloud', bucket, encodeURIComponent(file)), 'utf8')) as { resources: object }).resources);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-store-'));
    await fs.mkdir(path.join(dir, 'cloud', 'b'), { recursive: true });
    await write('main.clay', CONFIG);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['CommonJS', CJS, `exports.stores = ${stores()};`],
    ['CommonJS that exports an object made as it runs', CJS, `const all = {};\nall.stores = ${stores()};\nmodule.exports = all;`],
    ['CommonJS compiled from TypeScript', CJS, `Object.defineProperty(exports, '__esModule', { value: true });\nexports.stores = ${stores()};`],
    ['ESM', ESM, `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nexport const stores = ${stores()};`],
  ])('is used by every command, from a package in %s that gives no provider', async (_title, manifest, code) => {
    await install(code, manifest);

    expect(await codeOf('init')).toBe(0);
    expect(await codeOf('validate')).toBe(0);
    expect(await codeOf('plan', '--out', 'p.plan')).toBe(0);
    expect(await codeOf('apply', 'p.plan')).toBe(0);
    expect(await resources()).toEqual(['local_file.f']);
    expect(await run('output')).toMatchObject({ code: 0, stdout: expect.stringContaining('o = "x"') });
    expect(await run('state', 'list')).toMatchObject({ code: 0, stdout: 'local_file.f\n' });
    expect(await codeOf('state', 'rm', 'local_file.f')).toBe(0);
    expect(await codeOf('workspace', 'new', 'dev')).toBe(0);
    expect(await run('workspace', 'list')).toMatchObject({ stdout: '  default\n* dev\n' });

    expect(await resources('clay.workspaces/dev/s.json')).toEqual([]);
    expect(await exists('clay.state.json')).toBe(false);
    expect(await fs.readdir(path.join(dir, 'cloud', 'b'))).toHaveLength(2);
  });

  it('loads no package but the one that keeps the state, where nothing is planned', async () => {
    await installWith();
    await install('throw new Error("loaded");', CJS, 'clay-other');
    await write('main.clay', CONFIG.replace('{ cloud =', '{ other = "clay-other", cloud ='));

    for (const args of [['init'], ['output'], ['state', 'list'], ['state', 'pull'], ['workspace', 'list']]) expect(await codeOf(...args)).toBe(0);

    expect(await errorOf('plan')).toContain('package "clay-other" failed to load: loaded');
  });

  it('loads the package of no store where the state is kept by Clay', async () => {
    await install('throw new Error("loaded");');
    await write('main.clay', `clay {\n${PROVIDERS}}\n${FILE}`);

    expect(await codeOf('init')).toBe(0);
    expect(await codeOf('output')).toBe(0);
  });

  it('takes the same place from a package that no longer knows a setting init recorded', async () => {
    await install(`exports.stores = ${stores().replace('settings: {', "settings: { old: { type: 'text', default: 'x' },")};`);
    await codeOf('init');
    await installWith();

    expect(await errorOf('plan')).toContain('old of backend "cloud" "bucket" is unset in the configuration, and "x" where `clay init` took it; run `clay init`');
    expect(await codeOf('init')).toBe(0);
    expect(await codeOf('plan')).toBe(0);
  });

  it('is the same place under another name in providers', async () => {
    await installWith();
    await codeOf('init');
    await write('main.clay', CONFIG.replace('cloud =', 'sky =').replace('"cloud" "bucket"', '"sky" "bucket"'));

    expect(await codeOf('plan')).toBe(0);
  });

  describe('where the configuration names another place', () => {
    beforeEach(async () => {
      await installWith();
      await codeOf('init');
      await codeOf('apply', '--yes');
      await write('main.clay', FILE);
    });

    it('is refused to every command until init, without its package', async () => {
      await uninstall();

      for (const args of [['plan'], ['output'], ['workspace', 'list']])
        expect(await errorOf(...args)).toContain(
          'This directory keeps its state in "cloud://b/s.json" (bucket), and the configuration names "clay.state.json" (local); run `clay init`'
        );
    });

    it('is moved from by init, which loads the package the configuration names no more', async () => {
      expect(await run('init', '--yes')).toMatchObject({ code: 0, stdout: expect.stringContaining('Moved the state in "cloud://b/s.json" to "clay.state.json"') });

      expect(await run('plan')).toMatchObject({ code: 0, stdout: expect.stringContaining('No changes') });
    });

    it('is left where it is by an init that cannot load its package, which is named', async () => {
      await uninstall();

      expect(await errorOf('init', '--yes')).toContain('package "clay-cloud", whose state store `clay init` took before, is not installed: run npm install clay-cloud');
      expect(await errorOf('plan')).toContain('keeps its state in "cloud://b/s.json"');
    });

    it('names a lock it may hold where it never answers init', async () => {
      await installWith(`putIfAbsent: ${HANG},`);

      expect(await errorOf('init', '--yes')).toMatch(/Cloud may hold lock \S+ all the same/);
    });

    it('has a lock a killed init left there released by force-unlock', async () => {
      const { id } = newLockInfo('init');
      await write('cloud/b/s.json.lock', JSON.stringify({ ...newLockInfo('init'), id }));

      expect(await run('force-unlock', id)).toMatchObject({ code: 0, stdout: `Released lock ${id} on cloud://b/s.json\n` });

      expect(await exists('cloud/b/s.json.lock')).toBe(false);
    });
  });

  it('does not hide a lock at the place before where its package fails to load', async () => {
    await write('main.clay', FILE);
    await codeOf('init');
    const info = newLockInfo('init');
    await write('clay.state.json.lock', JSON.stringify(info));
    await write('main.clay', CONFIG);
    await install('throw new Error("broken");');

    const { code, stdout, stderr } = await run('force-unlock', info.id);

    expect(code).toBe(1);
    expect(stdout).toContain(`Released lock ${info.id}`);
    expect(stderr).toContain('Looking for it where the configuration keeps the state failed:');
    expect(stderr).toContain('package "clay-cloud" failed to load: broken');
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  describe('is refused where it is written', () => {
    it.each([
      ['a provider no package is named for', `clay {\n${BACKEND}}`, '', 'no provider is named "cloud"; name its package in clay { providers = { cloud = "..." } }', '"cloud"'],
      [
        'a provider a typo from one that comes with Clay',
        `clay {\n${BACKEND.replace('cloud', 'awz')}}`,
        '',
        'no provider is named "awz"; did you mean "aws"? Or name its package in clay { providers = { awz = "..." } }',
        '"awz"',
      ],
      [
        'a provider a typo from one the configuration names a package for',
        `clay {\n  providers = { cloud = "clay-cloud" }\n${BACKEND.replace('cloud', 'clod')}}`,
        '',
        'no provider is named "clod"; did you mean "cloud"?',
        '"clod"',
      ],
      [
        'the local provider, whatever package is named for it',
        `clay {\n  providers = { local = "clay-cloud" }\n${BACKEND.replace('cloud', 'local')}}`,
        '',
        'provider "local" gives no state store; backend "local", with one label',
        '"local"',
      ],
      [
        'a package that comes with Clay and holds no store',
        `clay {\n${BACKEND.replace('cloud', 'http')}}`,
        '',
        'package "@clay/provider-http" has no function exported as "stores", so it gives no state store',
        '"http"',
      ],
      ['a package that is not installed', CONFIG, '', 'package "clay-cloud" is not installed: run npm install clay-cloud', '"clay-cloud"'],
      ['a package with no stores', CONFIG, 'exports.x = 1;', 'package "clay-cloud" has no function exported as "stores", so it gives no state store', '"clay-cloud"'],
      ['a package that fails to make them', CONFIG, 'exports.stores = () => { throw "no"; };', 'package "clay-cloud" failed to make its state stores: no', '"clay-cloud"'],
      [
        'a store the package does not have',
        CONFIG.replace('"bucket"', '"disk"'),
        `exports.stores = ${stores()};`,
        'package "clay-cloud" has no state store "disk"; it has "bucket"',
        '"disk"',
      ],
      [
        'a name the store does not take',
        CONFIG.replace('key ', 'more = "x"\n    key '),
        `exports.stores = ${stores()};`,
        'backend "cloud" "bucket" takes only "bucket", "key", not "more"',
        'more',
      ],
    ])('for %s', async (_title, config, code, message, needle) => {
      await write('main.clay', config);
      if (code !== '') await install(code);

      const stderr = await errorOf('init');

      expect(stderr).toContain(message);
      expect(stderr).toContain(atOf(config, needle));
      expect(await exists('.clay')).toBe(false);
    });
  });

  it('wins over the store that comes with Clay, where providers lists its package', async () => {
    await installWith();
    await write('main.clay', CONFIG.replace('cloud =', 'aws =').replace('"cloud" "bucket"', '"aws" "bucket"'));

    expect(await codeOf('init')).toBe(0);
    expect(await resources()).toEqual([]);
  });

  it('is not what a plan takes a provider from', async () => {
    await installWith();
    await codeOf('init');
    await write('main.clay', `${CONFIG}resource "cloud_disk" "d" {}\n`);

    expect(await errorOf('plan')).toContain('If its provider comes from a package');
  });

  it('that never answers fails the command that asks it', async () => {
    await installWith();
    await codeOf('init');
    await installWith(`get: ${HANG},`);

    for (const args of [['init'], ['output'], ['state', 'list']])
      expect(await errorOf(...args)).toContain('the state store gave no answer: a call never ended, and nothing is left to run');
  });

  it('that never answers a lock is said to maybe hold it, naming how to free it', async () => {
    await installWith();
    await codeOf('init');
    await installWith(`putIfAbsent: ${HANG},`);

    expect(await errorOf('plan')).toMatch(/the state store gave no answer: .*\. Cloud may hold lock \S+ all the same; if it does, run clay force-unlock \S+/);
  });

  it('that never answers at all fails a command that holds its lock, and the lock is said to be left', async () => {
    await installWith();
    await codeOf('init');
    await installWith(`get: ${HANG},`);

    const stderr = await errorOf('plan');

    // The read that failed, and the release after it.
    expect(stderr.split('the state store gave no answer')).toHaveLength(3);
  });

  it('that takes a lock and throws is left with none, and the next run goes on', async () => {
    await installWith();
    await codeOf('init');
    await installWith('putIfAbsent: async (key, text) => { fs.writeFileSync(at(bucket, key), text); throw new TypeError("odd answer"); },');

    expect(await errorOf('plan')).toContain('Planning failed: odd answer');

    await installWith();
    expect(await codeOf('plan')).toBe(0);
  });

  it('that can neither read nor release the lock of a workspace says how to free it', async () => {
    await installWith();
    await codeOf('init');
    await codeOf('workspace', 'new', 'dev');
    const over = `locked: () => fs.existsSync(at(bucket, 'clay.workspaces/dev/s.json.lock')),
        get: async function (key) {
          if (this.locked()) throw new Error('403 on ' + key);
          const bytes = fs.readFileSync(at(bucket, key));
          return { bytes, version: 'v' + bytes.toString('hex') };
        },`;
    await installWith(over);

    expect(await errorOf('plan')).toMatch(
      /403 on clay\.workspaces\/dev\/s\.json\. The lock could not be released: 403 on .*s\.json\.lock\. If it is still held, run clay force-unlock \S+ with CLAY_WORKSPACE=dev/
    );
  });

  it('that never answers the release of a lock fails the command after its work', async () => {
    await installWith();
    await codeOf('init');
    await installWith(`deleteVersion: ${HANG},`);

    const { code, stdout, stderr } = await run('apply', '--yes');

    expect(code).toBe(1);
    expect(stdout).toContain('Apply complete!');
    expect(stderr).toContain('The lock could not be released:');
    expect(stderr).toContain('the state store gave no answer');
    expect(stderr).toMatch(/If it is still held, run clay force-unlock \S+ with CLAY_WORKSPACE=default/);
    expect(await resources()).toEqual(['local_file.f']);
  });

  it('that throws what is no error as a lock is released has it printed', async () => {
    await installWith();
    await codeOf('init');
    await installWith('deleteVersion: async () => { throw { toString() { throw new Error("no text"); } }; },');

    expect(await errorOf('plan')).toContain('The lock could not be released: {');
  });

  it.each([
    ['its message and what it holds', "new AggregateError([new Error('eu: 503'), 'us: 504'], 'every region failed')", 'every region failed: eu: 503; us: 504'],
    ['what it holds, where it has no message', "new AggregateError([new Error('eu: 503'), new Error('us: 504')])", 'eu: 503; us: 504'],
    ['its message, where it holds nothing', "new AggregateError([], 'cloud down')", 'cloud down'],
    ['its name, where it says nothing', 'new AggregateError([])', 'AggregateError'],
    ['its message, where what it holds is no list', "Object.assign(new AggregateError([], 'cloud down'), { errors: 'ab' })", 'cloud down'],
    ['its message, where it holds itself', "(() => { const all = new AggregateError([], 'cloud down'); all.errors = [all]; return all; })()", 'cloud down: cloud down'],
  ])('that throws an aggregate error fails the command with %s', async (_title, thrown, told) => {
    await installWith(`get: async () => { throw ${thrown}; },`);

    expect(await errorOf('init')).toBe(`Failed to initialize Clay in this directory: ${told}\n`);
  });

  it('that throws an error with no message as a lock is released has its name printed', async () => {
    await installWith();
    await codeOf('init');
    await installWith('deleteVersion: async () => { throw new RangeError(); },');

    expect(await errorOf('plan')).toContain('The lock could not be released: RangeError. If it is still held, run clay force-unlock');
  });

  it('that throws an error with no message as a lock is taken has its name printed', async () => {
    await installWith();
    await codeOf('init');
    await installWith('putIfAbsent: async () => { throw new RangeError(); }, get: async () => { throw new Error("403"); },');

    expect(await errorOf('plan')).toContain('RangeError. Cloud may hold lock');
  });

  it('that throws what is no error fails the command with what it threw', async () => {
    await installWith('get: async () => { throw "no such cloud"; },');

    expect(await errorOf('init')).toContain('no such cloud');
  });

  it('cannot end the command', async () => {
    await installWith('get: async () => process.exit(0),');

    expect(await errorOf('init')).toContain('process.exit was called, and a package cannot end a command');
  });

  it('refuses a state it holds that is not UTF-8, naming its place and line', async () => {
    await installWith();
    await codeOf('init');
    await fs.writeFile(path.join(dir, 'cloud', 'b', 's.json'), Buffer.from([0x7b, 0x0a, 0xff, 0x0a, 0x7d]));

    expect(await errorOf('plan')).toContain('cloud://b/s.json line 2 is not UTF-8 text');
  });

  it('that answers with no version never has its lock deleted', async () => {
    await installWith();
    await codeOf('init');
    await installWith(`get: async (key) => fs.existsSync(at(bucket, key)) ? { bytes: fs.readFileSync(at(bucket, key)) } : undefined,`);

    expect(await errorOf('output')).toContain('the state store Cloud answered get of "s.json" with what no store may answer, which is a bug in its package');
  });
});
