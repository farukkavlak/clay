import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput } from '../helpers';

const FILE = 'resource "local_file" "a" {\n  path    = "a.txt"\n  content = "hi"\n}\n';

describe('a copy of a project, with its state', () => {
  let dir: string;
  const original = () => path.join(dir, 'original');
  const copy = () => path.join(dir, 'copy');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-copied-'));
    await fs.mkdir(original());
    await fs.writeFile(path.join(original(), 'main.clay'), FILE);
    await clayOutput(original(), 'init');
    await clayOutput(original(), 'apply', '--yes');
    await fs.cp(original(), copy(), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reads its own file', async () => {
    await fs.writeFile(path.join(copy(), 'a.txt'), 'changed by hand');

    expect(await clayOutput(copy(), 'plan')).toContain('~ local_file.a will be updated');
  });

  it('destroys its own file and leaves the original', async () => {
    await clayOutput(copy(), 'destroy', '--yes');

    await expect(fs.access(path.join(copy(), 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(original(), 'a.txt'), 'utf8')).toBe('hi');
  });

  it('plans no change where the original is gone, as a checkout moved elsewhere', async () => {
    await fs.rm(original(), { recursive: true });

    expect(await clayOutput(copy(), 'plan')).toContain('No changes');
  });
});
