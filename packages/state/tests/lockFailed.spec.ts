import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalBackend, newLockInfo } from '../src';

// A disk that fails once the lock is in place cannot be had, so the open that flushes the directory fails.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

describe('a local lock that fails once it is in place', () => {
  let dir: string;
  let failures: number;

  const exists = (name: string) =>
    fs.access(path.join(dir, name)).then(
      () => true,
      () => false
    );

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-lock-failed-'));
    const { open } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fs.open).mockImplementation(async (...args) => {
      if (args[0] !== dir || failures === 0) return open(...args);

      failures -= 1;
      throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is released', async () => {
    failures = 1;

    await expect(new LocalBackend(dir).lock(newLockInfo('apply'))).rejects.toThrow(/^EIO: i\/o error$/);

    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it('is said to maybe be held where the release fails too', async () => {
    failures = 2;
    const info = newLockInfo('apply');

    await expect(new LocalBackend(dir).lock(info)).rejects.toMatchObject({
      message: `EIO: i/o error. ${path.join(dir, 'clay.state.json.lock')} may hold lock ${info.id} all the same; if it does, run clay force-unlock ${info.id} with CLAY_WORKSPACE=default`,
      failures: [{ code: 'EIO' }, { code: 'EIO' }],
    });
  });

  it('names only what failed where no lock could be put in place', async () => {
    failures = 0;
    await fs.writeFile(path.join(dir, 'file'), '');

    await expect(new LocalBackend(dir, path.join('file', 's.json')).lock(newLockInfo('apply'))).rejects.toThrow(
      expect.objectContaining({ code: 'ENOTDIR', message: expect.not.stringContaining('force-unlock') })
    );
  });
});
