import { emptyState } from '@clay/core';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalBackend, newLockInfo } from '../src';

const BUG = new TypeError('x is undefined');

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fs>();
  return { ...real, readFile: vi.fn(real.readFile) };
});

describe('a bug in Clay while it keeps the state in a file', () => {
  let dir: string;
  let backend: LocalBackend;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-local-bug-'));
    backend = new LocalBackend(dir);
    await backend.write({ ...emptyState(), lineage: 'l' });
  });

  afterEach(async () => {
    vi.mocked(fs.readFile).mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is not taken for a lock that cannot be read', async () => {
    const info = newLockInfo('apply');
    await backend.lock(info);
    vi.mocked(fs.readFile).mockRejectedValueOnce(BUG);

    await expect(backend.unlock(info.id)).rejects.toBe(BUG);
  });

  it('is not taken for a backup that cannot be made', async () => {
    const next = new LocalBackend(dir);
    vi.mocked(fs.readFile).mockRejectedValueOnce(BUG);

    await expect(next.write({ ...emptyState(), lineage: 'l' })).rejects.toBe(BUG);
  });
});
