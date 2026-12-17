import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay } from '../helpers';

const file = (name: string) => `resource "local_file" "f" {\n  path    = "${name}"\n  content = "f"\n}\n`;

describe('what an apply that fails leaves', () => {
  let dir: string;

  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)('node', [clay, ...args], { cwd: dir });
    return stdout.trim();
  };
  const apply = async (config: string) => {
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');
    return run('apply', '--yes', '--refresh=false');
  };
  const names = () => fs.readdir(dir);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-failed-destroy-'));
    await run('init');
    await apply(file('old'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('keeps in state an object it could not destroy, and leaves no lock', async () => {
    // A directory in place of the file cannot be removed as a file.
    await fs.rm(path.join(dir, 'old'));
    await fs.mkdir(path.join(dir, 'old'));

    await expect(apply('')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('Apply failed: local_file.f: ') as string });

    expect(await run('state', 'list')).toBe('local_file.f');
    expect(await names()).not.toContain('clay.state.json.lock');
    await fs.rmdir(path.join(dir, 'old'));
    expect(await apply('')).toContain('1 destroyed');
  });

  it('drops from state the old object of a replace whose create fails, and makes the new one next', async () => {
    await fs.mkdir(path.join(dir, 'new'));

    await expect(apply(file('new'))).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('Apply failed: local_file.f: ') as string });

    expect(await names()).not.toContain('old');
    expect(await names()).not.toContain('clay.state.json.lock');
    expect(await run('state', 'list')).not.toContain('local_file.f');
    await fs.rmdir(path.join(dir, 'new'));
    expect(await apply(file('new'))).toContain('1 added');
    expect(await fs.readFile(path.join(dir, 'new'), 'utf8')).toBe('f');
  });
});
