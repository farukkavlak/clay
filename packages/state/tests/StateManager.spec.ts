import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';

import { emptyState, State, STATE_VERSION } from '@clay/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalBackend } from '../src/backends/LocalBackend';
import { StateBackend } from '../src/StateBackend';
import { StateManager } from '../src/StateManager';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A backend that takes a moment to write and notes when two writes overlap. */
const slow = (log: string[], failing: number[] = []): StateBackend => {
  let running = 0;
  let calls = 0;

  return {
    location: 'slow',
    choice: { type: 'slow', where: 'slow', settings: {} },
    check: () => Promise.resolve(),
    exists: () => Promise.resolve(true),
    read: async () => emptyState(),
    writeIfAbsent: () => Promise.resolve(true),
    lock: () => Promise.resolve(),
    unlock: () => Promise.resolve(),
    forceUnlock: () => Promise.resolve(),
    write: async (state) => {
      const call = ++calls;
      log.push(`start ${state.serial}`);
      running += 1;
      if (running > 1) log.push('overlap');
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
      running -= 1;
      log.push(`end ${state.serial}`);
      if (failing.includes(call)) throw new Error(`write ${call} failed`);
    },
  };
};

/** A backend whose first lock is taken once `take` is called, any later one at once, and which notes every lock and unlock. */
function gated(calls: string[]) {
  let take: (() => void) | undefined;
  const backend: StateBackend = {
    ...slow([]),
    lock: async (info) => {
      calls.push(`lock ${info.operation}`);
      if (take !== undefined) return;

      await new Promise<void>((resolve) => {
        take = resolve;
      });
    },
    unlock: async () => {
      calls.push('unlock');
    },
    forceUnlock: () => Promise.resolve(),
  };

  return { backend, take: () => take?.() };
}

const place = () => ({ name: 'kept', pushWith: 'push it', write: () => Promise.resolve(), remove: () => Promise.resolve() });

const holding = (name: string): State => ({ version: STATE_VERSION, serial: 0, resources: { [`rt.${name}`]: { resourceType: 'rt', name, attributes: {} } } });

describe('StateManager', () => {
  let tmpDir: string;
  let stateManager: StateManager;

  const statePath = () => path.join(tmpDir, 'test.state.json');
  const backup = async () => JSON.parse(await fs.readFile(`${statePath()}.bak`, 'utf8')) as State;

  /** A run as apply and the state commands make it: every write under one lock. */
  const run = async (...states: State[]) => {
    await stateManager.lock('apply');
    for (const state of states) await stateManager.write(state);
    await stateManager.unlock();
  };

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-state-test-'));
    const backend = new LocalBackend(tmpDir, 'test.state.json');
    stateManager = new StateManager(backend);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns default empty state if file does not exist', async () => {
    const state = await stateManager.read();
    expect(state).toEqual({ version: STATE_VERSION, serial: 0, resources: {} });
  });

  it('writes and reads state correctly', async () => {
    const mockState: State = {
      version: STATE_VERSION,
      serial: 0,
      resources: {
        'mock_resource.test_a': {
          resourceType: 'mock_resource',
          name: 'test_a',
          attributes: { filename: 'foo.txt' },
        },
      },
    };

    await stateManager.lock('apply');
    await stateManager.write(mockState);

    const fileContent = await fs.readFile(path.join(tmpDir, 'test.state.json'));
    expect(JSON.parse(fileContent.toString('utf8'))).toEqual(mockState);

    const readState = await stateManager.read();
    expect(readState).toEqual(mockState);
  });

  it('keeps the deposed objects it is given, on disk and when read back', async () => {
    const withDeposed: State = {
      version: STATE_VERSION,
      serial: 0,
      resources: {},
      deposed: { 'mock_resource.test_a': [{ attributes: { filename: 'old.txt' }, sensitive: [['filename']], dependencies: ['mock_resource.b'] }] },
    };

    await stateManager.lock('apply');
    await stateManager.write(withDeposed);

    const fileContent = await fs.readFile(path.join(tmpDir, 'test.state.json'));
    expect(JSON.parse(fileContent.toString('utf8'))).toEqual(withDeposed);
    expect(await stateManager.read()).toEqual(withDeposed);
  });

  it('gives a state its lineage at the first write, and keeps it in every write after', async () => {
    const state: State = { version: STATE_VERSION, serial: 0, resources: {} };

    await stateManager.lock('apply');
    await stateManager.write(state);
    const first = await stateManager.read();
    await stateManager.write(state);
    const second = await stateManager.read();

    expect(first.lineage).toMatch(UUID);
    expect(state.lineage).toBe(first.lineage);
    expect(second.lineage).toBe(first.lineage);
  });

  it('keeps the lineage the state was read with', async () => {
    await stateManager.lock('apply');
    await stateManager.write({ version: STATE_VERSION, serial: 4, lineage: 'kept', resources: {} });

    const stored = await stateManager.read();
    expect(stored.lineage).toBe('kept');
  });

  it('counts every write in the serial, on disk and in the state it was given', async () => {
    const state: State = { version: STATE_VERSION, serial: 0, resources: {} };

    await stateManager.lock('apply');
    await stateManager.write(state);
    await stateManager.write(state);

    const stored = await stateManager.read();
    expect(state.serial).toBe(2);
    expect(stored.serial).toBe(2);
  });

  describe('writes started together', () => {
    it('go one after another, each with its own serial', async () => {
      const log: string[] = [];
      const manager = new StateManager(slow(log));
      await manager.lock('apply');
      const state = emptyState();

      await Promise.all([manager.write(state), manager.write(state), manager.write(state)]);

      expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
    });

    it('keep 20 writes started together whole', async () => {
      const manager = new StateManager(new LocalBackend(tmpDir, 'test.state.json'));
      await manager.lock('apply');
      const state = emptyState();
      const writes: Promise<void>[] = [];

      for (let index = 0; index < 20; index++) {
        state.resources[`mock_resource.r${index}`] = { resourceType: 'mock_resource', name: `r${index}`, attributes: {} };
        writes.push(manager.write(state));
      }
      await Promise.all(writes);

      const stored = await manager.read();
      expect(stored.serial).toBe(20);
      expect(Object.keys(stored.resources)).toHaveLength(20);
    });

    it('write the state as it is when their turn comes', async () => {
      const manager = new StateManager(new LocalBackend(tmpDir, 'test.state.json'));
      await manager.lock('apply');
      const state = emptyState();

      const writes = [manager.write(state), manager.write(state)];
      state.resources['mock_resource.late'] = { resourceType: 'mock_resource', name: 'late', attributes: {} };
      await Promise.all(writes);

      const stored = await manager.read();
      expect(Object.keys(stored.resources)).toEqual(['mock_resource.late']);
    });

    it('reach the backend after one before them failed, at the serial it did not reach', async () => {
      const log: string[] = [];
      const manager = new StateManager(slow(log, [1]));
      await manager.lock('apply');
      const state = emptyState();

      const [first, second] = await Promise.allSettled([manager.write(state), manager.write(state)]);

      expect(first).toMatchObject({ status: 'rejected', reason: { message: 'write 1 failed' } });
      expect(second.status).toBe('fulfilled');
      expect(log).toEqual(['start 1', 'end 1', 'start 1', 'end 1']);
      expect(state.serial).toBe(1);
    });
  });

  // The state may now hold what the older version cannot read.
  it('writes the version of this Clay, whatever version the state was read at', async () => {
    const state: State = { version: STATE_VERSION - 1, serial: 0, resources: {} };

    await stateManager.lock('apply');
    await stateManager.write(state);

    const stored = await stateManager.read();
    expect(stored.version).toBe(STATE_VERSION);
    expect(state.version).toBe(STATE_VERSION);
  });

  describe('writeIfAbsent', () => {
    const empty: State = { version: STATE_VERSION, serial: 0, resources: {} };

    beforeEach(async () => {
      await stateManager.lock('init');
    });

    it('writes the state when none is stored yet, with a lineage of its own', async () => {
      expect(await stateManager.writeIfAbsent(empty)).toBe(true);
      expect(await stateManager.read()).toEqual({ ...empty, lineage: expect.stringMatching(UUID) });
    });

    it('keeps the lineage the state already has', async () => {
      expect(await stateManager.writeIfAbsent({ ...empty, lineage: 'kept' })).toBe(true);
      const stored = await stateManager.read();
      expect(stored.lineage).toBe('kept');
    });

    it('keeps the stored state and says it wrote nothing', async () => {
      const stored: State = { version: STATE_VERSION, serial: 0, resources: { 'mock_resource.a': { resourceType: 'mock_resource', name: 'a', attributes: {} } } };
      await stateManager.write(stored);

      expect(await stateManager.writeIfAbsent(empty)).toBe(false);
      expect(await stateManager.read()).toEqual(stored);
    });

    // A directory that cannot be written makes the write fail with EACCES.
    it('throws when the state cannot be written at all', async () => {
      await fs.chmod(tmpDir, 0o500);

      try {
        await expect(stateManager.writeIfAbsent(empty)).rejects.toThrow(/EACCES/);
      } finally {
        await fs.chmod(tmpDir, 0o700);
      }
    });
  });

  it('throws error for non-ENOENT errors', async () => {
    // A directory at the state path makes the read fail with EISDIR.
    const statePath = path.join(tmpDir, 'test.state.json');
    await fs.mkdir(statePath);

    await expect(stateManager.read()).rejects.toThrow();
  });

  describe('Locking', () => {
    it('creates a lock file', async () => {
      await stateManager.lock('apply');
      const lockPath = path.join(tmpDir, 'test.state.json.lock');
      const lockFile = await fs.stat(lockPath);
      expect(lockFile.isFile()).toBe(true);
    });

    it('removes lock file on unlock', async () => {
      await stateManager.lock('apply');
      await stateManager.unlock();
      const lockPath = path.join(tmpDir, 'test.state.json.lock');
      await expect(fs.stat(lockPath)).rejects.toThrow(/ENOENT/);
    });

    it('accepts unlock even if not locked', async () => {
      await expect(stateManager.unlock()).resolves.not.toThrow();
    });

    it('rethrows generic errors during lock', async () => {
      // A missing directory makes the write fail with ENOENT, which is not EEXIST, so it is rethrown.
      const invalidBackend = new LocalBackend('/non/existent/path/xyz/123');
      const invalidManager = new StateManager(invalidBackend);
      await expect(invalidManager.lock('apply')).rejects.toThrow(/ENOENT/);
    });

    it('rethrows generic errors during unlock', async () => {
      // A directory that cannot be written makes the unlink fail with EACCES.
      await stateManager.lock('apply');
      await fs.chmod(tmpDir, 0o500);

      try {
        await expect(stateManager.unlock()).rejects.toThrow(/EACCES/);
      } finally {
        await fs.chmod(tmpDir, 0o700);
      }
    });
  });

  describe('a run stopped at once', () => {
    it('releases the lock it was taking, and takes none for work that goes on after it', async () => {
      const calls: string[] = [];
      const { backend, take } = gated(calls);
      const manager = new StateManager(backend);

      const locking = manager.lock('apply');
      const stopping = manager.stop();
      take();
      await locking;
      await stopping;

      await expect(manager.lock('plan')).rejects.toThrow('This run is stopping, so it takes no lock');
      expect(calls).toEqual(['lock apply', 'unlock']);
      expect(manager.held).toBe(false);
    });
  });

  describe('a write without the lock', () => {
    const refused = 'A write needs the state lock, and none is held';

    it('is refused, and nothing is written', async () => {
      await expect(stateManager.write(holding('a'))).rejects.toThrow(refused);
      expect(await fs.readdir(tmpDir)).toEqual([]);
    });

    it('is refused as a line of the journal too', async () => {
      await expect(stateManager.record(holding('a'), 'rt.a')).rejects.toThrow(refused);
      expect(await fs.readdir(tmpDir)).toEqual([]);
    });

    it('is refused where none is stored yet', async () => {
      await expect(stateManager.writeIfAbsent(holding('a'))).rejects.toThrow(refused);
      expect(await fs.readdir(tmpDir)).toEqual([]);
    });

    it('is refused once the lock is released', async () => {
      const written = holding('a');
      await run(written);

      await expect(stateManager.write(holding('b'))).rejects.toThrow(refused);
      expect(await stateManager.read()).toEqual(written);
    });
  });

  describe('Backup', () => {
    it('has nothing to back up before the first state', async () => {
      await run(holding('a'));

      await expect(fs.stat(`${statePath()}.bak`)).rejects.toThrow(/ENOENT/);
    });

    it('holds the state from before the run, however many times the run writes', async () => {
      const before = holding('a');
      await run(before);

      const last = holding('d');
      await run(holding('b'), holding('c'), last);

      expect(await backup()).toEqual(before);
      expect(await stateManager.read()).toEqual(last);
    });

    it('holds the state the last run left, once the next one writes', async () => {
      await run(holding('a'));
      const last = holding('b');
      await run(last);

      await run(holding('c'));

      expect(await backup()).toEqual(last);
    });
  });

  describe('a backup that cannot be written', () => {
    let before: State;

    // A directory at the backup path makes the copy fail with something other than ENOENT.
    beforeEach(async () => {
      before = holding('a');
      await run(before);
      await stateManager.lock('apply');
      await fs.mkdir(`${statePath()}.bak`);
    });

    it('stops the write and leaves the state as it was', async () => {
      await expect(stateManager.write({ version: STATE_VERSION, serial: 3, resources: {} })).rejects.toThrow(
        `Could not back up ${statePath()} to ${statePath()}.bak (EISDIR); the state was not written`
      );
      expect(await stateManager.read()).toEqual(before);
    });

    it('is tried again by the next write of the run', async () => {
      await expect(stateManager.write({ version: STATE_VERSION, serial: 3, resources: {} })).rejects.toThrow(/Could not back up/);
      await fs.rmdir(`${statePath()}.bak`);

      await stateManager.write({ version: STATE_VERSION, serial: 4, resources: {} });

      expect(await backup()).toEqual(before);
    });
  });

  describe('a write that fails halfway', () => {
    it('leaves the state that was there, whole', async () => {
      const before: State = { version: STATE_VERSION, serial: 0, resources: { 'mock_resource.a': { resourceType: 'mock_resource', name: 'a', attributes: {} } } };
      await stateManager.lock('apply');
      await stateManager.write(before);

      // A directory at the temp path makes the write fail before the state file is touched.
      await fs.mkdir(path.join(tmpDir, 'test.state.json.tmp'));

      await expect(stateManager.write({ version: STATE_VERSION, serial: 5, resources: {} })).rejects.toThrow();
      expect(await stateManager.read()).toEqual(before);
    });

    it('leaves nothing beside the state file when it succeeds', async () => {
      await run({ version: STATE_VERSION, serial: 0, resources: {} });

      expect(await fs.readdir(tmpDir)).toEqual(['test.state.json']);
    });
  });

  describe('what a run changed that its state does not hold', () => {
    it('is each address whose record failed, also after the journal broke', async () => {
      const broken: StateBackend = { ...slow([], [1, 2]), append: () => Promise.reject(new Error('append failed')) };
      const manager = new StateManager(broken, undefined, place());
      await manager.lock('apply');
      const state = holding('a');

      await expect(manager.record(state, 'rt.a')).rejects.toThrow('append failed');
      await expect(manager.record(state, 'rt.b')).rejects.toThrow('write 1 failed');

      expect(manager.unsaved).toEqual({ addresses: ['rt.a', 'rt.b'], file: 'kept', pushWith: 'push it' });
    });

    it('is an address whose journal line cannot be made, and the next one is still appended', async () => {
      const append = vi.fn(async () => {});
      const manager = new StateManager({ ...slow([], []), append }, undefined, place());
      await manager.lock('apply');
      const state = holding('a');
      state.resources['rt.a'].attributes = { content: 1n };

      await expect(manager.record(state, 'rt.a')).rejects.toThrow('BigInt');

      expect(append).not.toHaveBeenCalled();
      await manager.record(state, 'rt.b');
      expect(append).toHaveBeenCalledOnce();
      expect(manager.unsaved).toEqual({ addresses: ['rt.a'], file: 'kept', pushWith: 'push it' });
    });

    it('is kept at the highest serial a write was tried with, as the backend may have taken it', async () => {
      const serials: number[] = [];
      const broken: StateBackend = { ...slow([], [1]), append: () => Promise.reject(new Error('append failed')) };
      const manager = new StateManager(broken, undefined, { ...place(), write: async ({ serial }) => void serials.push(serial) });
      await manager.lock('apply');
      const state = { ...holding('a'), serial: 5 };

      const together = [manager.record(state, 'rt.a'), manager.record(state, 'rt.b')];
      for (const recorded of together) await expect(recorded).rejects.toThrow('append failed');
      await expect(manager.write(state)).rejects.toThrow('write 1 failed');

      expect(serials).toEqual([7, 7]);
      expect(state.serial).toBe(5);
    });

    it('names the file left where it cannot be removed, and the write that works still does', async () => {
      const error = new Error('remove failed');
      const manager = new StateManager(slow([], [1]), undefined, { ...place(), remove: () => Promise.reject(error) });
      await manager.lock('apply');
      const state = holding('a');
      await expect(manager.record(state, 'rt.a')).rejects.toThrow('write 1 failed');

      await manager.write(state);

      expect(manager.unsaved).toBeUndefined();
      expect(manager.unsavedLeft).toEqual({ file: 'kept', error });
    });

    it('removes no file it did not write', async () => {
      const removed: string[] = [];
      const unwritable = { ...place(), write: () => Promise.reject(new Error('disk full')), remove: async () => void removed.push('kept') };
      const manager = new StateManager(slow([], [1]), undefined, unwritable);
      await manager.lock('apply');
      const state = holding('a');
      await expect(manager.record(state, 'rt.a')).rejects.toThrow('write 1 failed');
      expect(manager.unsaved).toMatchObject({ failure: { error: { message: 'disk full' }, before: false } });

      await manager.write(state);

      expect(removed).toEqual([]);
    });

    it('says the file holds an earlier state where a later one could not be kept', async () => {
      let writes = 0;
      const full = { ...place(), write: () => (++writes === 1 ? Promise.resolve() : Promise.reject(new Error('disk full'))) };
      const manager = new StateManager(slow([], [1, 2]), undefined, full);
      await manager.lock('apply');
      const state = holding('a');
      await expect(manager.record(state, 'rt.a')).rejects.toThrow('write 1 failed');
      await expect(manager.record(state, 'rt.b')).rejects.toThrow('write 2 failed');

      expect(manager.unsaved).toMatchObject({ addresses: ['rt.a', 'rt.b'], failure: { error: { message: 'disk full' }, before: true } });
    });

    it.each([
      ['no failure once a later write to the file works', [1, 2], 1, false, undefined],
      ['no earlier state in a file removed since', [1, 3], 2, true, { error: new Error('disk full'), before: false }],
    ])('says %s', async (_, refused, full, saveBetween, failure) => {
      let writes = 0;
      const manager = new StateManager(slow([], refused), undefined, { ...place(), write: () => (++writes === full ? Promise.reject(new Error('disk full')) : Promise.resolve()) });
      await manager.lock('apply');
      const state = holding('a');
      await expect(manager.record(state, 'rt.a')).rejects.toThrow('write 1 failed');
      if (saveBetween) await manager.write(state);
      await expect(manager.record(state, 'rt.b')).rejects.toThrow(/write \d failed/);

      expect(manager.unsaved?.failure).toEqual(failure);
    });

    it('leaves out what a later write saved', async () => {
      const manager = new StateManager(slow([], [1, 3]), undefined, place());
      await manager.lock('apply');
      const state = holding('a');

      await expect(manager.record(state, 'rt.a')).rejects.toThrow('write 1 failed');
      await manager.write(state);
      await expect(manager.record(state, 'rt.b')).rejects.toThrow('write 3 failed');

      expect(manager.unsaved).toEqual({ addresses: ['rt.b'], file: 'kept', pushWith: 'push it' });
    });
  });
});
