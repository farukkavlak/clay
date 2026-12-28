import { emptyState } from '@clay/core';
import { BackendBlock, ConfigError } from '@clay/parser';
import { OpenRequest, TextStore } from '@clay/provider';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { backendFrom, Environment, newLockInfo, PackageStores, StateLocked, StateManager, StoreBackend } from '../src';
import { CheckedStore } from '../src/backends/CheckedStore';
import { MemoryStore, memoryStore, memoryStores, MemoryTexts, packageStores, storeBlock } from './memoryStore';

const dir = path.resolve('/project');
const PLACE = 'bucket = "b"\n    key = "env/s.json"';

const built = (block: BackendBlock, from: PackageStores, env: Environment = {}) => backendFrom(block, dir, env, from) as StoreBackend;

const errorOf = (block: BackendBlock, from = memoryStores(new Map())): ConfigError => {
  try {
    built(block, from);
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected the block to be refused');
};

const LABEL = { line: 2, column: 19 };

const broken = (): TextStore => {
  throw new TypeError('x is undefined');
};

/** Holds the parts given, and one whose reading throws. */
const throwing = (name: string, parts: object = {}) => Object.defineProperty({ ...parts }, name, { enumerable: true, get: broken });

const full = ({ refuse }: OpenRequest) => refuse('bucket', 'is "b", and it is full');

const adding = ({ values, env }: OpenRequest) => {
  Object.assign(values, { token: env.CLOUD_TOKEN });
  return new MemoryStore(new Map(), 'b');
};

describe('a backend on a store of a package', () => {
  it('is chosen by its package and its store, with the defaults filled in', () => {
    expect(built(storeBlock(PLACE), memoryStores(new Map())).choice).toEqual({
      package: 'clay-cloud',
      type: 'bucket',
      where: 'memory://b/env/s.json',
      settings: { key: 'env/s.json', bucket: 'b', fast: false },
    });
  });

  it('opens the store with the key, the values it declares and the environment', () => {
    let asked: OpenRequest | undefined;
    const open = (request: OpenRequest) => {
      asked = request;
      return new MemoryStore(new Map(), 'b');
    };

    built(storeBlock(`${PLACE}\n    site = "https://s.example"\n    fast = true`), packageStores({ bucket: memoryStore(open) }), { CLOUD_TOKEN: 't' });

    expect(asked).toMatchObject({ key: 'env/s.json', values: { bucket: 'b', fast: true, site: 'https://s.example/' }, env: { CLOUD_TOKEN: 't' } });
  });

  it.each([
    ['a credential', 'token = "x"', 'token of backend "cloud" "bucket" is read from CLOUD_TOKEN, never from the configuration, which is checked in', 'token'],
    ['a text of another type', 'mode = 1', 'mode of backend "cloud" "bucket" is a string written out', 'mode'],
    ['a flag of another type', 'fast = "yes"', 'fast of backend "cloud" "bucket" is true or false written out', 'fast'],
    ['a URL that is none', 'site = "x"', 'site of backend "cloud" "bucket" is "x", which is not a URL', 'site'],
    ['a URL with credentials', 'site = "https://me:pw@x"', 'site of backend "cloud" "bucket" holds credentials, which would be printed wherever the address is', 'site'],
  ])('refuses %s, at the value', (_title, line, message, name) => {
    const error = errorOf(storeBlock(`${line}\n    ${PLACE}`));

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 3, column: name.length + 8 });
  });

  it('refuses a name it does not take, at the name', () => {
    const error = errorOf(storeBlock(`more = "x"\n    ${PLACE}`));

    expect(error.message).toBe('backend "cloud" "bucket" takes only "bucket", "mode", "fast", "site", "key", not "more"');
    expect(error.position).toMatchObject({ line: 3, column: 5 });
  });

  it.each([
    ['bucket', 'key = "k"'],
    ['key', 'bucket = "b"'],
  ])('refuses a block with no %s, at its label', (name, body) => {
    const error = errorOf(storeBlock(body));

    expect(error.message).toBe(`backend "cloud" "bucket" needs "${name}"`);
    expect(error.position).toMatchObject(LABEL);
  });

  it.each([
    ['/k', 'is "/k", which must not start or end with "/"'],
    ['a//k', 'is "a//k", which must not hold "//"'],
    ['a/S.LOCK', 'is "a/S.LOCK", and a name ending in .lock is what Clay keeps beside a state'],
    ['a/CLAY.Workspaces/Dev/s.json', 'is "a/CLAY.Workspaces/Dev/s.json", which is where Clay keeps the state of workspace "dev"'],
    ['s.lock', 'is "s.lock", and a name ending in .lock is what Clay keeps beside a state'],
    ['clay.workspaces/dev/s.json', 'is "clay.workspaces/dev/s.json", which is where Clay keeps the state of workspace "dev"'],
    ['k'.repeat(56), 'would give its lock a key of 61 characters, and Memory takes 60 at most'],
  ])('refuses the key %s, at the value', (key, problem) => {
    const error = errorOf(storeBlock(`key = "${key}"\n    bucket = "b"`));

    expect(error.message).toBe(`key of backend "cloud" "bucket" ${problem}`);
    expect(error.position).toMatchObject({ line: 3, column: 11 });
  });

  it('takes the longest key whose lock fits', () => {
    expect(built(storeBlock(`key = "${'k'.repeat(55)}"\n    bucket = "b"`), memoryStores(new Map())).location).toBe(`memory://b/${'k'.repeat(55)}`);
  });

  it('places what the store refuses at the value', () => {
    const error = errorOf(storeBlock(PLACE), packageStores({ bucket: memoryStore(full) }));

    expect(error.message).toBe('bucket of backend "cloud" "bucket" is "b", and it is full');
    expect(error.position).toMatchObject({ line: 3, column: 14 });
  });

  it('places an error the store throws at its label', () => {
    const error = errorOf(storeBlock(PLACE), packageStores({ bucket: memoryStore(broken) }));

    expect(error.message).toBe('x is undefined');
    expect(error.position).toMatchObject(LABEL);
    expect(error.cause).toHaveProperty('thrown', expect.any(TypeError));
  });

  const store = memoryStore(() => new MemoryStore(new Map(), 'b'));

  it.each([
    ['no object of stores', undefined, 'package "clay-cloud" gives no object of state stores'],
    ['a promise of them', Promise.resolve({ bucket: store }), 'package "clay-cloud" gives no object of state stores'],
    ['no store of that name', { disk: store, tape: store }, 'package "clay-cloud" has no state store "bucket"; it has "disk", "tape"'],
    ['no store', {}, 'package "clay-cloud" has no state store "bucket"'],
    ['a store that is no object', { bucket: 1 }, 'state store "bucket" of package "clay-cloud" is no object'],
    ['a store that cannot be opened', { bucket: { settings: {} } }, 'state store "bucket" of package "clay-cloud" has no function "open"'],
    ['a store that declares no settings', { bucket: { open: store.open } }, 'state store "bucket" of package "clay-cloud" has no "settings"'],
    [
      'a store with a key of its own',
      { bucket: { ...store, settings: { key: { type: 'text' } } } },
      'state store "bucket" of package "clay-cloud" declares the setting "key", which is Clay\'s own',
    ],
    [
      'a setting of an unknown type',
      { bucket: { ...store, settings: { n: { type: 'number' } } } },
      'state store "bucket" of package "clay-cloud" declares the setting "n" in a way Clay does not know',
    ],
    [
      'a default of another type',
      { bucket: { ...store, settings: { n: { type: 'flag', default: 'no' } } } },
      'state store "bucket" of package "clay-cloud" declares the setting "n" in a way Clay does not know',
    ],
    [
      'an empty default',
      { bucket: { ...store, settings: { n: { type: 'text', default: '' } } } },
      'state store "bucket" of package "clay-cloud" declares the setting "n" in a way Clay does not know',
    ],
    [
      'a required that is no flag',
      { bucket: { ...store, settings: { n: { type: 'text', required: 'no' } } } },
      'state store "bucket" of package "clay-cloud" declares the setting "n" in a way Clay does not know',
    ],
    ['secrets that are no texts', { bucket: { ...store, secrets: { token: 1 } } }, 'state store "bucket" of package "clay-cloud" has "secrets" that do not map names to texts'],
  ])('is refused at its label where the package gives %s', (_title, stores, message) => {
    const error = errorOf(storeBlock(PLACE), packageStores(stores));

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject(LABEL);
  });

  const unread = 'state store "bucket" of package "clay-cloud" cannot be read';

  it.each([
    ['its stores', throwing('bucket'), 'package "clay-cloud" gives state stores that cannot be read'],
    ['how to open one', { bucket: throwing('open', store) }, unread],
    ['its settings', { bucket: throwing('settings', store) }, unread],
    ['a setting', { bucket: { ...store, settings: throwing('n') } }, unread],
    ['the type of a setting', { bucket: { ...store, settings: { n: throwing('type') } } }, unread],
    ['the names of its credentials', { bucket: throwing('secrets', store) }, unread],
    ['a credential', { bucket: { ...store, secrets: throwing('token') } }, unread],
  ])('is refused at its label where reading %s throws', (_title, stores, message) => {
    const error = errorOf(storeBlock(PLACE), packageStores(stores));

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject(LABEL);
    expect(error.cause).toHaveProperty('thrown', expect.any(TypeError));
  });

  it('opens a store that is an instance of a class as its own', () => {
    class Bucket {
      readonly settings = {};
      private readonly texts: MemoryTexts = new Map();

      open(): TextStore {
        return new MemoryStore(this.texts, 'own');
      }
    }

    expect(built(storeBlock('key = "k"'), packageStores({ bucket: new Bucket() })).location).toBe('memory://own/k');
  });

  it('records nothing the store adds to what it is handed', () => {
    const { choice } = built(storeBlock(PLACE), packageStores({ bucket: memoryStore(adding) }), { CLOUD_TOKEN: 'secret' });

    expect(choice.settings).toEqual({ key: 'env/s.json', bucket: 'b', fast: false });
  });

  it.each(['constructor', 'toString'])('takes a setting named %s, which every object has', (name) => {
    const settings = { [name]: { type: 'text', required: true } };
    const from = packageStores({ bucket: { ...store, settings } });

    expect(built(storeBlock(`${name} = "x"\n    key = "k"`), from).choice.settings).toEqual({ key: 'k', [name]: 'x' });
    expect(errorOf(storeBlock('key = "k"'), from).message).toBe(`backend "cloud" "bucket" needs "${name}"`);
  });

  it.each(['s.bak', 's.journal'])('takes the key %s, since only a local state has one beside it', (key) => {
    expect(built(storeBlock(`key = "${key}"\n    bucket = "b"`), memoryStores(new Map())).location).toBe(`memory://b/${key}`);
  });

  it.each([
    ['an error with no message', Object.assign(new TypeError('x'), { message: '' }), 'TypeError'],
    ['what is no error', 'no cloud', 'no cloud'],
    ['nothing', undefined, 'undefined'],
  ])('says what it can of %s the store throws', (_title, thrown, message) => {
    const open = (): TextStore => {
      throw thrown;
    };

    expect(errorOf(storeBlock(PLACE), packageStores({ bucket: memoryStore(open) })).message).toBe(message);
  });

  it('has no store toString', () => {
    expect(errorOf(storeBlock(PLACE, 'toString')).message).toBe('package "clay-cloud" has no state store "toString"; it has "bucket"');
  });

  it('keeps the state, its lock and its workspaces as texts of the store', async () => {
    const texts: MemoryTexts = new Map();
    const backend = built(storeBlock(PLACE), memoryStores(texts));
    const info = newLockInfo('apply');
    const dev = backend.workspace('dev');

    await backend.lock(info);
    await expect(backend.lock(newLockInfo('plan'))).rejects.toThrow(StateLocked);
    await backend.writeIfAbsent({ ...emptyState(), lineage: 'l' });
    await dev.prepare();
    await dev.writeIfAbsent({ ...emptyState(), lineage: 'l' });

    expect([...texts.keys()].sort()).toEqual(['b/env/clay.workspaces/dev/s.json', 'b/env/s.json', 'b/env/s.json.lock']);
    expect(await backend.listWorkspaces()).toEqual(['default', 'dev']);

    await backend.unlock(info.id);
    expect(texts.has('b/env/s.json.lock')).toBe(false);
  });
});

describe('a text of the store that is not UTF-8', () => {
  const NOT_UTF8 = Buffer.from([0x7b, 0x0a, 0xff, 0x0a, 0x7d]);

  it('is refused as the state, with its place and line', async () => {
    const backend = built(storeBlock(PLACE), memoryStores(new Map([['b/env/s.json', NOT_UTF8]])));

    await expect(backend.read()).rejects.toThrow('memory://b/env/s.json line 2 is not UTF-8 text');
  });

  it('is a state already there, which a first write leaves in place', async () => {
    const texts: MemoryTexts = new Map([['b/env/s.json', NOT_UTF8]]);

    expect(await built(storeBlock(PLACE), memoryStores(texts)).writeIfAbsent({ ...emptyState(), lineage: 'l' })).toBe(false);
    expect(texts.get('b/env/s.json')).toBe(NOT_UTF8);
  });

  it('names no run as the lock, and says how to free it', async () => {
    const [before, after] = JSON.stringify({ ...newLockInfo('apply'), who: '|' }).split('|');
    const lock = Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]);
    const backend = built(storeBlock(PLACE), memoryStores(new Map([['b/env/s.json.lock', lock]])));

    await expect(backend.lock(newLockInfo('apply'))).rejects.toThrow(
      'State is locked by a run that left no word of who it is. If that run is gone, remove memory://b/env/s.json.lock'
    );
  });
});

/** A store with some of its calls answered in other ways, as no type can stop JavaScript from. */
function answering(calls: Record<string, unknown>, texts: MemoryTexts = new Map()): StoreBackend {
  const open = () => Object.assign(new MemoryStore(texts, 'b'), calls);
  return built(storeBlock(PLACE), packageStores({ bucket: memoryStore(open) }));
}

const bug = (call: string, key = 'env/s.json') => `the state store Memory answered ${call} of "${key}" with what no store may answer, which is a bug in its package`;

describe('a store that breaks its contract', () => {
  it.each([
    ['null', null],
    ['no version', { bytes: Buffer.from('{}') }],
    ['an empty version', { bytes: Buffer.from('{}'), version: '' }],
    ['a text in place of its bytes', { text: '{}', version: 'v' }],
    ['bytes whose reading throws', throwing('bytes', { version: 'v' })],
    ['bytes that cannot be copied', { bytes: new Proxy(new Uint8Array(1), {}), version: 'v' }],
  ])('is refused where get answers %s', async (_title, answer) => {
    await expect(answering({ get: async () => answer }).read()).rejects.toThrow(bug('get'));
  });

  it('is refused with what the reading threw as the cause', async () => {
    const answer = throwing('version', { bytes: Buffer.from('{}') });

    await expect(answering({ get: async () => answer }).read()).rejects.toMatchObject({ message: bug('get'), cause: { thrown: expect.any(TypeError) } });
  });

  it('has a state read as it was checked, though the store changes its bytes after', async () => {
    const bytes = Buffer.from('not json');
    const { guard } = packageStores({});
    const store = new CheckedStore(Object.assign(new MemoryStore(new Map(), 'b'), { get: async () => ({ bytes, version: 'v' }) }), guard);

    const stored = await store.get('k');
    bytes.fill(0);

    expect(stored).toEqual({ bytes: Buffer.from('not json'), version: 'v' });
  });

  it('never has a lock deleted whose version it does not give', async () => {
    const info = newLockInfo('apply');
    const texts: MemoryTexts = new Map([['b/env/s.json.lock', JSON.stringify(info)]]);
    const backend = answering({ get: async () => ({ bytes: Buffer.from(JSON.stringify(info)) }) }, texts);

    await expect(backend.unlock(info.id)).rejects.toThrow(bug('get', 'env/s.json.lock'));

    expect(texts.has('b/env/s.json.lock')).toBe(true);
  });

  it('has a lock deleted by the version that was checked, though the answer gives another when read again', async () => {
    const info = newLockInfo('apply');
    const versions = ['v1', ''];
    const get = async () => Object.defineProperty({ bytes: Buffer.from(JSON.stringify(info)) }, 'version', { get: () => versions.shift() });
    const deleted: unknown[] = [];
    const deleteVersion = async (_key: string, version: unknown) => {
      deleted.push(version);
      return 'deleted';
    };

    await answering({ get, deleteVersion }).unlock(info.id);

    expect(deleted).toEqual(['v1']);
  });

  it.each([
    ['none', true],
    ['one whose reading throws', throwing('raced')],
  ])('is said to maybe hold the lock where its answer to taking it is %s', async (_title, answer) => {
    const info = newLockInfo('apply');

    await expect(answering({ putIfAbsent: async () => answer }).lock(info)).rejects.toThrow(
      `${bug('putIfAbsent', 'env/s.json.lock')}. Memory may hold lock ${info.id} all the same; if it does, run clay force-unlock ${info.id}`
    );
  });

  it.each([
    ['nothing', undefined],
    ['a race that is no error', { raced: 'x' }],
    ['a race whose reading throws', throwing('raced')],
  ])('is refused where deleteVersion answers %s', async (_title, answer) => {
    const info = newLockInfo('apply');
    const texts: MemoryTexts = new Map([['b/env/s.json.lock', JSON.stringify(info)]]);

    await expect(answering({ deleteVersion: async () => answer }, texts).unlock(info.id)).rejects.toThrow(bug('deleteVersion', 'env/s.json.lock'));
  });

  it.each([
    ['a page that is no list', 'x'],
    ['a key that is no text', [{ key: 1 }]],
    ['a key of another prefix', [{ key: 'another/clay.workspaces/dev/s.json', size: 1 }]],
    ['a size that is no number', [{ key: 'env/clay.workspaces/dev/s.json', size: '1' }]],
    ['a key whose reading throws', [throwing('key')]],
    ['a page with a hole', Object.assign([], { length: 1 })],
    ['a page whose reading throws', Object.defineProperty([], Symbol.iterator, { get: broken })],
  ])('is refused where list gives %s', async (_title, page) => {
    const backend = answering({
      async *list() {
        yield page;
      },
    });

    await expect(backend.listWorkspaces()).rejects.toThrow(bug('list', 'env/clay.workspaces/'));
  });

  it.each([
    ['no name', { name: '' }, 'the state store has no name'],
    ['no place', { place: () => 1 }, bug('place')],
    ['an error where it says its place', { place: broken }, 'x is undefined'],
    ['no way to delete a lock', { deleteVersion: undefined, list: 1 }, 'the state store has no function deleteVersion, list'],
    ['a length that is no text', { tooLong: () => true }, bug('tooLong', 'env/s.json.lock')],
  ])('is refused at its label where it gives %s', (_title, calls, message) => {
    expect(() => answering(calls)).toThrow(expect.objectContaining({ message, position: expect.objectContaining(LABEL) }));
  });

  it.each([
    ['reading its name', 'name'],
    ['reading one of its calls', 'get'],
  ])('is refused at its label where %s throws', (_title, part) => {
    const open = () => Object.defineProperty(new MemoryStore(new Map(), 'b'), part, { get: broken });
    const error = errorOf(storeBlock(PLACE), packageStores({ bucket: memoryStore(open) }));

    expect(error).toMatchObject({ message: 'the state store cannot be read', position: LABEL });
  });

  it.each([
    ['no answer', null],
    ['an answer whose reading throws', throwing('done')],
  ])('is refused where list ends with %s', async (_title, answer) => {
    const backend = answering({ list: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => answer }) }) });

    await expect(backend.listWorkspaces()).rejects.toThrow(bug('list', 'env/clay.workspaces/'));
  });

  it('is asked through the guard, every call', async () => {
    const guarded: unknown[] = [];
    const guard: PackageStores['guard'] = async (work) => {
      const answer = await work();
      guarded.push(answer);
      return answer;
    };
    const texts: MemoryTexts = new Map();
    const backend = built(storeBlock(PLACE), { ...memoryStores(texts), guard });
    const info = newLockInfo('apply');

    await backend.lock(info);
    await backend.write({ ...emptyState(), lineage: 'l' });
    await backend.unlock(info.id);
    await backend.workspace('dev').remove();
    await backend.listWorkspaces();

    // The lock taken, the state written, the lock read and deleted, the workspace removed, then the listing started, its page and its end.
    expect(guarded).toHaveLength(8);
    expect(guarded.filter((answer) => answer !== undefined).slice(0, 3)).toMatchObject(['written', { version: expect.any(String) }, 'deleted']);
  });
});

describe('a lock that fails to be taken', () => {
  const LOCK = 'b/env/s.json.lock';
  const odd = new TypeError('odd answer');
  const written = (texts: MemoryTexts) => async (key: string, text: string) => {
    texts.set(`b/${key}`, text);
    throw odd;
  };

  it('is released where the store took it and threw', async () => {
    const texts: MemoryTexts = new Map();

    await expect(answering({ putIfAbsent: written(texts) }, texts).lock(newLockInfo('apply'))).rejects.toBe(odd);

    expect(texts.has(LOCK)).toBe(false);
  });

  it('is left to another run that holds it, and names what failed', async () => {
    const other = JSON.stringify(newLockInfo('plan'));
    const texts: MemoryTexts = new Map([[LOCK, other]]);
    const putIfAbsent = async () => {
      throw odd;
    };

    await expect(answering({ putIfAbsent }, texts).lock(newLockInfo('apply'))).rejects.toBe(odd);

    expect(texts.get(LOCK)).toBe(other);
  });

  it.each([
    ['read', 'get'],
    ['deleted', 'deleteVersion'],
  ])('is said to maybe be held where it cannot be %s', async (_title, call) => {
    const texts: MemoryTexts = new Map();
    const info = newLockInfo('apply');
    const refused = new Error('403');
    const calls = {
      putIfAbsent: written(texts),
      [call]: async () => {
        throw refused;
      },
    };

    await expect(answering(calls, texts).lock(info)).rejects.toMatchObject({
      message: `odd answer. Memory may hold lock ${info.id} all the same; if it does, run clay force-unlock ${info.id} with CLAY_WORKSPACE=default`,
      cause: { errors: [odd, refused] },
    });
  });
});

const forbidden = async () => {
  throw new Error('403');
};

describe('a lock that fails to be released', () => {
  const LOCK = 'b/env/s.json.lock';

  it('is said with how to free it in its workspace', async () => {
    const texts: MemoryTexts = new Map([['b/env/clay.workspaces/dev/s.json', 'x']]);
    const manager = new StateManager(answering({ deleteVersion: forbidden }, texts).workspace('dev'));
    await manager.lock('apply');

    await expect(manager.unlock()).rejects.toThrow(/^403\. If it is still held, run clay force-unlock \S+ with CLAY_WORKSPACE=dev$/);
  });

  it('is not said to be free to release where another run holds it', async () => {
    const texts: MemoryTexts = new Map();
    const manager = new StateManager(answering({}, texts));
    await manager.lock('apply');
    texts.set(LOCK, JSON.stringify(newLockInfo('plan')));

    await expect(manager.unlock()).rejects.toThrow(/^memory:\/\/b\/env\/s\.json\.lock holds a lock this run did not take, so it is left in place$/);
  });
});

describe('a bug in Clay while it opens a store', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is thrown as it is, and not as a mistake in the block', () => {
    const bug = new TypeError('x is undefined');
    vi.spyOn(CheckedStore.prototype, 'tooLong').mockImplementation(() => {
      throw bug;
    });

    expect(() => built(storeBlock(PLACE), memoryStores(new Map()))).toThrow(bug);
  });
});

/** A backend on a store in memory, but for `answers`. */
const backendWith = (answers: object) => built(storeBlock(PLACE), packageStores({ bucket: memoryStore(() => Object.assign(new MemoryStore(new Map(), 'b'), answers)) }));

describe('a store that says another request was on the key', () => {
  const raced = { raced: new Error('409') };

  it('fails the write with what the store said, which is no bug in Clay', async () => {
    const backend = backendWith({ putIfAbsent: async () => raced });

    await expect(backend.writeIfAbsent({ ...emptyState(), lineage: 'l' })).rejects.toMatchObject({ message: '409', thrown: raced.raced });
  });

  it('fails the release with what the store said, which is no bug in Clay', async () => {
    const backend = backendWith({ deleteVersion: async () => raced });
    const info = newLockInfo('apply');
    await backend.lock(info);

    await expect(backend.unlock(info.id)).rejects.toMatchObject({ message: '409', thrown: raced.raced });
  });
});
