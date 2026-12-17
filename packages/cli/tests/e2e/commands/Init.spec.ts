import { STATE_VERSION } from '@clay/core';
import { LocalBackend, newLockInfo } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, failureIn } from '../helpers';

describe('init against real files', () => {
  let dir: string;

  const stateWithResource = {
    version: STATE_VERSION,
    serial: 0,
    lineage: 'lineage',
    resources: { 'local_file.a': { id: 'a.txt', resourceType: 'local_file', name: 'a', attributes: { content: 'hello' } } },
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-init-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('starts an empty state in a new directory and leaves nothing else behind', async () => {
    await clayOutput(dir, 'init');

    expect(await new LocalBackend(dir).read()).toEqual({ version: STATE_VERSION, serial: 0, lineage: expect.stringMatching(/^[0-9a-f-]{36}$/), resources: {} });
    expect(await fs.readdir(dir)).toEqual(['clay.state.json']);
  });

  it('says what it found when it runs again', async () => {
    await clayOutput(dir, 'init');

    expect(await clayOutput(dir, 'init')).toContain('Kept the state already here');
  });

  it('keeps the resources a second init finds', async () => {
    await new LocalBackend(dir).write(stateWithResource);

    expect(await clayOutput(dir, 'init')).toContain('Kept the state already here');
    expect(await new LocalBackend(dir).read()).toEqual(stateWithResource);
  });

  it('writes no state while another run holds the lock, and leaves that lock', async () => {
    const lock = JSON.stringify({ ...newLockInfo('apply'), host: 'elsewhere' });
    await fs.writeFile(path.join(dir, 'clay.state.json.lock'), lock);

    const { code, stderr } = await failureIn(dir, 'init');

    expect(code).toBe(1);
    expect(stderr).toContain('State is locked by apply');
    expect(await fs.readdir(dir)).toEqual(['clay.state.json.lock']);
    expect(await fs.readFile(path.join(dir, 'clay.state.json.lock'), 'utf8')).toBe(lock);
  });
});
