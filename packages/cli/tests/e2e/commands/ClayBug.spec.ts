import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, installPackage, runIn } from '../helpers';

/** Breaks the function upper calls, and the one a plan file is read with, for one text each, and the release of the lock where asked, as a bug in Clay would. */
const PLANTED = `
const upper = String.prototype.toUpperCase;
String.prototype.toUpperCase = function () {
  if (String(this) === 'planted') throw new TypeError('x is undefined');
  return upper.call(this);
};
const parse = JSON.parse;
JSON.parse = (text, ...rest) => {
  if (String(text).startsWith('["planted"')) throw new TypeError('x is undefined');
  return parse(text, ...rest);
};
const { unlink } = require('node:fs/promises');
require('node:fs/promises').unlink = async (file) => {
  if (process.env.PLANTED_UNLOCK && String(file).endsWith('.lock')) throw new TypeError('x is undefined');
  return unlink(file);
};`;

const file = (name: string, content: string) => `resource "local_file" "${name}" {\n  path    = "${name}.txt"\n  content = ${content}\n}\n`;

describe('a bug in Clay', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-bug-'));
    await fs.writeFile(path.join(dir, 'planted.cjs'), PLANTED, 'utf8');
    await clayOutput(dir, 'init');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const write = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');
  const planted = () => ({ ...process.env, NODE_OPTIONS: `--require "${path.join(dir, 'planted.cjs')}"` });
  const broken = (...args: string[]) => runIn(dir, args, planted());

  it('is said to be one at plan, with what Clay was working on and where in its code it came up', async () => {
    await write(file('a', 'upper("planted")'));

    const { code, stderr } = await broken('plan');

    expect(code).toBe(1);
    expect(stderr).toContain(
      'Planning failed: this is a bug in Clay, not in your configuration.\n\n  while working on main.clay line 3, in resource "local_file" "a":\n\n  3:   content = upper("planted")\n'
    );
    expect(stderr).toMatch(/\n\nTypeError: x is undefined\n {4}at .*planted\.cjs.*\n {4}at .*functions\.js/);
  });

  it('stops an apply, and what was made before it is in the state', async () => {
    await write(`resource "command_exec" "e" {\n  command = "printf planted"\n}\n${file('a', 'upper(command_exec.e.stdout)')}${file('b', 'command_exec.e.stdout')}`);

    const { code, stderr } = await broken('apply', '--yes', '--parallelism', '1');

    expect(code).toBe(1);
    expect(stderr).toContain('Apply failed: this is a bug in Clay, not in your configuration.\n\n  while working on main.clay line 6, in resource "local_file" "a":');
    const names = await fs.readdir(dir);
    expect(names.filter((name) => name.endsWith('.txt'))).toEqual([]);
    expect(await clayOutput(dir, 'state', 'list')).toBe('command_exec.e\n');
    expect(names.filter((name) => name.includes('.lock'))).toEqual([]);
  });

  it.each([
    ['after a plan that worked', '"x"', ''],
    ['beside why the plan failed', 'var.none', 'Planning failed: '],
  ])('is said to be one where it leaves the lock, %s', async (_, content, first) => {
    await write(file('a', content));

    const { code, stderr } = await runIn(dir, ['plan'], { ...planted(), PLANTED_UNLOCK: '1' });

    expect(code).toBe(1);
    expect(stderr.startsWith(first)).toBe(true);
    expect(stderr).toMatch(
      /The lock could not be released: x is undefined\. If it is still held, run clay force-unlock \S+ with CLAY_WORKSPACE=default\n\nThe cause is a bug in Clay, not in your configuration:\n\nTypeError: x is undefined\n {4}at .*planted\.cjs.*\n {4}at .*LocalBackend\.js/
    );
  });

  it('is not taken for a plan file that cannot be read, to be made again', async () => {
    await write(file('a', '"x"'));
    await fs.writeFile(path.join(dir, 'p.plan'), '["planted"]', 'utf8');

    const { code, stderr } = await broken('apply', 'p.plan');

    expect(code).toBe(1);
    expect(stderr).toMatch(/^Apply failed: this is a bug in Clay, not in your configuration\.\n\nTypeError: x is undefined\n/);
    expect(stderr).not.toContain('clay plan --out');
  });

  it('is not what a TypeError of a provider is', async () => {
    await installPackage(
      dir,
      'clay-cloud',
      `module.exports = (kit) => ({
        name: 'cloud', resources: ['cloud_disk'], dataSources: [],
        getSchema: async () => ({}), validate: async () => { throw new TypeError('x is undefined'); },
        plan: async () => {}, read: async () => null, create: async () => ({}), update: async () => ({}), delete: async () => {},
        getDataSourceSchema: async () => ({}), validateDataSource: async () => {}, readDataSource: async () => ({}),
      });`
    );
    await write('clay {\n  providers = { cloud = "clay-cloud" }\n}\nresource "cloud_disk" "a" {}\n');

    const { stderr } = await runIn(dir, ['plan']);

    expect(stderr).toContain('Planning failed: x is undefined\n\n  on main.clay line 4, in resource "cloud_disk" "a":');
  });
});
