import { emptyState } from '@clay/core';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StateLocked } from '../src';
import { LocalBackend } from '../src/backends/LocalBackend';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  return { ...real, rmdir: vi.fn(real.rmdir) };
});

const lockInfo = { id: 'run', operation: 'plan', who: 'me', host: 'here', pid: 1, created: 'now' };

const eio = () => Object.assign(new Error('EIO: i/o error, rmdir'), { code: 'EIO', syscall: 'rmdir' });

describe('a folder of a workspace that cannot be removed', () => {
  let dir: string;
  let backend: LocalBackend;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-local-folder-'));
    backend = new LocalBackend(dir).workspace('dev');
    await backend.prepare();
    await backend.lock(lockInfo);
  });

  afterEach(async () => {
    vi.mocked(fs.rmdir).mockReset();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('fails no release', async () => {
    vi.mocked(fs.rmdir).mockRejectedValue(eio());

    await backend.unlock(lockInfo.id);

    await expect(fs.readdir(path.dirname(backend.location))).resolves.toEqual([]);
  });

  it('hides no refusal of the lock, so a run goes on waiting for it', async () => {
    vi.mocked(fs.rmdir).mockRejectedValue(eio());

    await expect(backend.lock({ ...lockInfo, id: 'other' })).rejects.toThrow(StateLocked);
  });

  it('is told of where the error is not the one of the removal', async () => {
    await backend.writeIfAbsent({ ...emptyState(), lineage: 'dev' });
    vi.mocked(fs.rmdir).mockRejectedValue(new TypeError('not a removal'));

    await expect(backend.unlock(lockInfo.id)).rejects.toThrow('not a removal');
  });
});
