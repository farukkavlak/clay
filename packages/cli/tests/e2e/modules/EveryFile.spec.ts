import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, refusalIn } from '../helpers';

describe('a directory with several .clay files', () => {
  let dir: string;

  const fileResource = (name: string, content: string) => `resource "local_file" "${name}" {\n  path = "${path.join(dir, `${name}.txt`)}"\n  content = "${content}"\n}`;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-every-file-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('applies the blocks of every file, at the root and in a module, which refer to each other', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'outputs.clay'), 'output "text" { value = local.text }', 'utf8');
    await fs.writeFile(path.join(dir, 'm', 'locals.clay'), 'locals { text = "from the module" }', 'utf8');
    await fs.writeFile(path.join(dir, 'main.clay'), fileResource('a', '${module.m.text}'), 'utf8');
    await fs.writeFile(path.join(dir, 'modules.clay'), 'module "m" { source = "./m" }', 'utf8');

    await clayOutput(dir, 'apply', '--yes');

    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('from the module');
  });

  it('refuses a block declared in two files, showing the second', async () => {
    await fs.writeFile(path.join(dir, 'a.clay'), fileResource('x', 'one'), 'utf8');
    await fs.writeFile(path.join(dir, 'b.clay'), fileResource('x', 'two'), 'utf8');

    const output = await refusalIn(dir, 'plan');

    expect(output).toContain('resource "local_file" "x" is declared twice, first on a.clay line 1');
    expect(output).toContain('on b.clay line 1');
  });

  it('refuses a directory with no .clay file', async () => {
    await fs.writeFile(path.join(dir, '.hidden.clay'), fileResource('x', 'one'), 'utf8');

    expect(await refusalIn(dir, 'plan')).toContain('Planning failed: no .clay file in the directory');
  });

  it('refuses a link to nothing by its name', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), fileResource('x', 'one'), 'utf8');
    await fs.symlink('nowhere', path.join(dir, 'gone.clay'));

    expect(await refusalIn(dir, 'plan')).toContain('Planning failed: gone.clay is listed but not found');
  });

  it('applies a saved plan with the files it was made from, not one added after', async () => {
    await fs.writeFile(path.join(dir, 'a.clay'), fileResource('a', 'one'), 'utf8');
    await clayOutput(dir, 'plan', '--out', 'plan.json');
    await fs.writeFile(path.join(dir, 'b.clay'), fileResource('b', 'two'), 'utf8');

    await clayOutput(dir, 'apply', 'plan.json');

    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('one');
    await expect(fs.access(path.join(dir, 'b.txt'))).rejects.toThrow('ENOENT');
  });
});
