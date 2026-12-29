import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installPackage, refusalIn, runIn } from '../helpers';

const CONFIG = 'clay {\n  providers = { cloud = "clay-cloud" }\n}\noutput "x" { value = var.missing }\n';
const CHANGED = `resource "null_resource" "m" {}\n${CONFIG}`;

/** Changes main.clay as it loads, once the command has read the file to find the package. */
const CHANGING = `
require('node:fs').writeFileSync('main.clay', ${JSON.stringify(CHANGED)});
module.exports = () => ({
  name: 'cloud',
  resources: [],
  dataSources: [],
  getSchema: async () => ({}),
  validate: async () => {},
  plan: async () => ({}),
  read: async () => null,
  getDataSourceSchema: async () => ({}),
  validateDataSource: async () => {},
  readDataSource: async () => ({}),
  create: async () => ({}),
  update: async () => ({}),
  delete: async () => {},
});`;

// The error points at a line of the file as it was read, not as it is when the error is shown.
describe('the source line of an error', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-source-line-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['plan', 'plan', []],
    ['validate', 'validate', []],
    ['a plain apply', 'apply', ['-y']],
  ])('is quoted from what %s read when the file changes on disk', async (_, command, options) => {
    await fs.writeFile(path.join(dir, 'main.clay'), CONFIG, 'utf8');
    await installPackage(dir, 'clay-cloud', CHANGING);

    expect(await refusalIn(dir, command, ...options)).toContain('\n  4: output "x" { value = var.missing }');
    expect(await fs.readFile(path.join(dir, 'main.clay'), 'utf8')).toBe(CHANGED);
  });

  it('has its caret under the column the parser gives, on a line indented with tabs', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), 'output "x" {\n\tvalue = var.missing\n}\n', 'utf8');

    expect(await refusalIn(dir, 'validate')).toContain('\n  2: \tvalue = var.missing\n     \t        ^');
  });

  it('is cut around the caret where the line is very long, in little memory', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), `output "x" { /* ${'a'.repeat(40_000_000)} */ value = local.nope }\n`, 'utf8');

    const { code, stderr } = await runIn(dir, ['validate'], { ...process.env, NODE_OPTIONS: '--max-old-space-size=500' });

    expect(stderr).toContain(`\n  1: ...${'a'.repeat(88)} */ value = local.nope }\n     ${' '.repeat(103)}^`);
    expect(code).toBe(1);
  });
});
