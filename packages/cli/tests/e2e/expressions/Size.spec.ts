import { emptyState } from '@clay/core';
import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clayOutput, failureIn, refusalIn, runIn } from '../helpers';

const MEGABYTE = 1024 * 1024;

/** Each local holds the one before it twice, so the value doubles with each. */
const doubling = (first: string, each: (last: string) => string, times = 40) => {
  const locals = Array.from({ length: times }, (_, step) => `  l${step + 1} = ${each(`local.l${step}`)}`);
  return `variable "v" {\n  type    = string\n  default = "s"\n}\nlocals {\n  l0 = ${first}\n${locals.join('\n')}\n}\n`;
};

describe('a value too large to walk or to keep', () => {
  let dir: string;

  const written = async (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-size-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([['validate'], ['plan'], ['apply', '--yes']])('is refused by %s at the local that makes it, before anything is written', async (...command) => {
    await written(doubling('"s"', (last) => `{ a = ${last}, b = ${last} }`));

    const refused = await failureIn(dir, ...command);

    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/This gives a value larger than 64 MB\n\n {2}on main\.clay line \d+, in local "l\d+":\n\n.* = \{ a = local\.l\d+, b = local\.l\d+ \}\n +\^/);
    await expect(fs.readdir(dir)).resolves.toEqual(['main.clay']);
  });

  it.each([
    ['a value not known yet, whose type alone doubles', 'var.v', (last: string) => `var.v == "x" ? [${last}, ${last}] : [${last}, ${last}]`],
    ['a list, whose type stays small', `"${'s'.repeat(MEGABYTE)}"`, (last: string) => `tolist([${last}, ${last}])`],
    ['a text', `"${'s'.repeat(MEGABYTE)}"`, (last: string) => `"\${${last}}\${${last}}"`],
  ])('is refused for %s', async (_, first, each) => {
    await written(doubling(first, each));

    const refused = await failureIn(dir, 'plan');

    expect(refused.stderr).toContain('This gives a value larger than 64 MB\n\n  on main.clay line ');
  });

  it.each([
    ['a list', (last: string) => `[${Array.from({ length: 200 }, () => last).join(', ')}]`],
    ['a map', (last: string) => `{ ${Array.from({ length: 200 }, (_, at) => `k${at} = ${last}`).join(', ')} }`],
    ['a for', (last: string) => `[for i in local.l1 : ${last}]`],
    ['a for with keys', (last: string) => `{ for i, x in local.l1 : "k\${i}" => ${last} }`],
  ])('is refused for %s of sensitive values before their marks fill the memory', async (_, each) => {
    const first = `[${Array.from({ length: 200 }, () => 'local.l0').join(', ')}]`;
    const more = Array.from({ length: 2 }, (__, step) => `  l${step + 2} = ${each(`local.l${step + 1}`)}`);
    await written(`locals {\n  l0 = sensitive("s")\n  l1 = ${first}\n${more.join('\n')}\n}\n`);

    const refused = await failureIn(dir, 'plan');

    expect(refused.stderr).toContain('This gives a value larger than 64 MB\n\n  on main.clay line ');
  });

  it('is read where many objects or modules make it together, as each is within the limit', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written(
      `resource "local_file" "f" {\n  count   = 2\n  path    = "${dir}/out\${count.index}.txt"\n  content = sensitive(file("long.txt"))\n}\noutput "paths" {\n  value = [for f in local_file.f : f.path]\n}\n`
    );

    expect(await clayOutput(dir, 'plan')).toContain('Plan: 2 to add');
  });

  it('is refused where the state would hold too much of it, and nothing is made', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written(`resource "local_file" "f" {\n  count   = 7\n  path    = "out\${count.index}.txt"\n  content = file("long.txt")\n}\n`);

    const refused = await failureIn(dir, 'apply', '--yes');

    expect(refused.code).toBe(1);
    expect(refused.stderr).toBe(
      'Apply failed: The state would hold about 281 MB, and Clay keeps at most 256 MB. The largest: local_file.f[0] (41 MB), local_file.f[1] (41 MB), local_file.f[2] (41 MB)\n'
    );
    expect(await fs.readdir(dir)).not.toContain('out0.txt');
  });

  it('is refused where the outputs would hold too much of it', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written(Array.from({ length: 7 }, (_, at) => `output "o${at}" {\n  value = file("long.txt")\n}\n`).join(''));

    expect(await refusalIn(dir, 'plan')).toContain('The state would hold about 281 MB, and Clay keeps at most 256 MB. The largest: output o0 (41 MB)');
  });

  it('is planned over a state that large already, as long as it does not grow', async () => {
    const t = 'x'.repeat(40 * MEGABYTE);
    const resources = Object.fromEntries(
      Array.from({ length: 7 }, (_, key) => [`null_resource.r[${key}]`, { resourceType: 'null_resource', name: 'r', key, attributes: { id: `${key}`, triggers: { t } } }])
    );
    await new LocalBackend(dir).write({ ...emptyState(), lineage: 'one', resources });
    await fs.writeFile(path.join(dir, 'long.txt'), t, 'utf8');
    const config = 'resource "null_resource" "r" {\n  count    = 8\n  triggers = { t = file("long.txt") }\n}\n';

    await written(config);
    expect(await refusalIn(dir, 'plan')).toContain('The state would hold about 321 MB');
    await written(config.replace('8', '7'));
    await clayOutput(dir, 'plan', '--detailed-exitcode');
  }, 60_000);

  it('is refused where it is read and no state could hold it', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'output "t" {\n  value = file("long.txt")\n}\n', 'utf8');
    await written('module "m" {\n  source = "./m"\n  count  = 14\n}\noutput "n" {\n  value = length(module.m)\n}\n');

    const refused = await failureIn(dir, 'plan');

    expect(refused.stderr).toContain('This gives a value larger than 512 MB\n\n  on main.clay line 6, in output "n":');
  });

  it('is refused where it is read and only its type is that large', async () => {
    const outputs = Array.from({ length: 60 }, (_, at) => `output "o${at}" {\n  value = local.l16\n}`);
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(
      path.join(dir, 'm', 'main.clay'),
      `${doubling('var.v', (last) => `var.v == "x" ? [${last}, ${last}] : [${last}, ${last}]`, 16)}${outputs.join('\n')}\n`,
      'utf8'
    );
    await written('module "m" {\n  source = "./m"\n}\noutput "n" {\n  value = module.m\n}\n');

    const refused = await failureIn(dir, 'validate');

    expect(refused.stderr).toContain('This gives a value larger than 512 MB\n\n  on main.clay line 5, in output "n":');
  });

  it('is refused where a long text is held many times over', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(10 * MEGABYTE), 'utf8');
    await written('output "o" {\n  value = [for i in [1, 2, 3, 4, 5, 6, 7] : file("long.txt")]\n}\n');

    const refused = await failureIn(dir, 'apply', '--yes');

    expect(refused.stderr).toContain('This gives a value larger than 64 MB\n\n  on main.clay line 2, in output "o":');
  });

  // Fourteen of them are longer than any text Node holds.
  it.each([
    ['a string', `"${'${file("long.txt")}'.repeat(14)}"`],
    ['format', `format("${'%s'.repeat(14)}"${', file("long.txt")'.repeat(14)})`],
    ['join, by its separator', `join(file("long.txt"), [for i in [${'0, '.repeat(15)}] : ""])`],
  ])('is refused where %s puts long texts together', async (_, value) => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written(`output "o" {\n  value = length(\n    ${value}\n  )\n}\n`);

    const refused = await failureIn(dir, 'plan');

    expect(refused.stderr).toContain(`This gives a value larger than 64 MB\n\n  on main.clay line 3, in output "o":\n\n  3:     `);
    expect(refused.stderr).toMatch(/^ {9}\^$/m);
  });

  it('is joined where the separator would make it that large and stands between no items', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written('output "o" {\n  value = [length(join(file("long.txt"), [file("long.txt")])), join(file("long.txt"), [])]\n}\n');

    expect(await clayOutput(dir, 'plan')).toContain(`+ o = [${40 * MEGABYTE},""]`);
  });

  it('is refused at the block whose values are that large together, and nothing is made', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written('resource "local_file" "f" {\n  path    = file("long.txt")\n  content = file("long.txt")\n}\n');

    const refused = await failureIn(dir, 'apply', '--yes');

    expect(refused.stderr).toContain('local_file is given values larger than 64 MB together\n\n  on main.clay line 1, in resource "local_file" "f":');
    await expect(fs.access(path.join(dir, 'clay.state.json'))).rejects.toThrow('ENOENT');
  });

  it('is counted, cut and padded in little memory', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), '\u3042'.repeat(5_000_000), 'utf8');
    await written('locals {\n  t = file("long.txt")\n}\noutput "o" {\n  value = "${length(local.t)} ${format("%.3s", local.t)} ${format("%5s", local.t) == local.t}"\n}\n');

    const { code, stdout, stderr } = await runIn(dir, ['plan'], { ...process.env, NODE_OPTIONS: '--max-old-space-size=150' });

    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout).toContain('+ o = "5000000 \u3042\u3042\u3042 true"');
  });

  it('is read from the configuration in little memory', async () => {
    await written(`output "o" {\n  value = length("${'x'.repeat(8_000_000)}")\n}\n`);

    const { code, stdout, stderr } = await runIn(dir, ['plan'], { ...process.env, NODE_OPTIONS: '--max-old-space-size=150' });

    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(stdout).toContain('+ o = 8000000');
  });

  // Node gives up on a repeated group past 8,388,608 steps.
  it.each([
    ['a string', `"${'x'.repeat(9_000_000)}"`, 9_000_000],
    ['a string full of escapes', `"${String.raw`\n`.repeat(9_000_000)}"`, 9_000_000],
    ['one line of a heredoc', `<<END\n${'x'.repeat(9_000_000)}\nEND`, 9_000_001],
    ['one line of a heredoc full of dollars', `<<END\n${'$'.repeat(9_000_000)}\nEND`, 9_000_001],
  ])('is read from the configuration as %s', async (_, text, length) => {
    await written(`locals {\n  t = ${text}\n}\noutput "o" {\n  value = length(local.t)\n}\n`);

    expect(await clayOutput(dir, 'plan')).toContain(`+ o = ${length}`);
  });

  it('is kept in little memory where each of its characters is escaped', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), '\u200B'.repeat(20_000_000), 'utf8');
    await written('output "o" {\n  sensitive = true\n  value     = file("long.txt")\n}\n');

    const { code, stderr } = await runIn(dir, ['apply', '--yes'], { ...process.env, NODE_OPTIONS: '--max-old-space-size=650' });

    expect(stderr).toBe('');
    expect(code).toBe(0);
  }, 60_000);

  it('is kept where it is large and within the limit', async () => {
    await fs.writeFile(path.join(dir, 'long.txt'), 'x'.repeat(40 * MEGABYTE), 'utf8');
    await written('output "o" {\n  sensitive = true\n  value     = file("long.txt")\n}\n');

    await clayOutput(dir, 'apply', '--yes');

    const { size } = await fs.stat(path.join(dir, 'clay.state.json'));
    expect(size).toBeGreaterThan(40 * MEGABYTE);
  });
});
