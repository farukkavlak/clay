import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput } from '../helpers';

describe('a config with a module', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-config-name-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is the same for the root config and a module it calls', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'output "text" { value = "from the module" }', 'utf8');
    const root = `
      module "m" { source = "./m" }
      resource "local_file" "a" {
        path = "${path.join(dir, 'a.txt')}"
        content = "\${module.m.text}"
      }
    `;
    await fs.writeFile(path.join(dir, 'main.clay'), root, 'utf8');

    await clayOutput(dir, 'apply', '--yes');

    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('from the module');
  });

  // Providers get plain values, so a relative path is relative to cwd.
  it('leaves a relative path in a module relative to where clay runs', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'resource "local_file" "inner" { path = "./inner.txt"  content = "x" }', 'utf8');
    await fs.writeFile(path.join(dir, 'main.clay'), 'module "m" { source = "./m" }', 'utf8');

    await clayOutput(dir, 'apply', '--yes');

    expect(await fs.readFile(path.join(dir, 'inner.txt'), 'utf8')).toBe('x');
    await expect(fs.access(path.join(dir, 'm', 'inner.txt'))).rejects.toThrow();
  });

  it('is what validate checks', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), 'variable "v" { default = "x" }', 'utf8');

    expect(await clayOutput(dir, 'validate')).toContain('Configuration is valid');
  });
});
