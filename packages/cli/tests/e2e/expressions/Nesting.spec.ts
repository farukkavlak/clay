import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clay, clayOutput, failureIn } from '../helpers';

const deep = (open: string, inner: string, close: string, levels: number) => open.repeat(levels) + inner + close.repeat(levels);

function nestedMap(levels: number, inner: unknown): unknown {
  let value = inner;
  for (let level = 0; level < levels; level++) value = { a: value };
  return value;
}

function nestedList(levels: number, inner: unknown): unknown {
  let value = inner;
  for (let level = 0; level < levels; level++) value = [value];
  return value;
}

// The deepest value the parser takes, through every step that walks a value.
describe('a value nested as deep as the parser takes', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-nesting-'));
    const config = `
      variable "v" {
        type    = ${deep('list(', 'string', ')', 100)}
        default = ${deep('[', '"s"', ']', 100)}
      }
      variable "o" {
        type    = ${deep('object({a=', 'string', '})', 100)}
        default = ${deep('{a=', '"s"', '}', 100)}
      }
      locals {
        maps  = ${deep('{a=', '1', '}', 100)}
        calls = ${deep('tolist(', '[1]', ')', 100)}
      }
      resource "local_file" "f" {
        path    = "${path.join(dir, 'f.txt')}"
        content = "x"
      }
      output "v" { value = var.v }
      output "o" { value = var.o }
      output "maps" { value = local.maps }
      output "calls" { value = local.calls }
    `;
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // A value too deep must be refused, not overflow the stack, so the deepest one taken has to leave stack to spare.
  it('is planned with 350 KB of stack, about a third of what Node gives', async () => {
    const { stdout } = await promisify(execFile)('node', ['--stack-size=350', clay, 'plan'], { cwd: dir });

    expect(stdout).toContain('Plan: 1 to add');
  });

  it('is planned to a file, applied from it, kept in state, and planned again as no change', async () => {
    await clayOutput(dir, 'plan', '--out', 'plan.json');
    await clayOutput(dir, 'apply', 'plan.json');
    const outputs = JSON.parse(await clayOutput(dir, 'output', '--json')) as Record<string, { value: unknown }>;

    expect(outputs.v.value).toEqual(nestedList(100, 's'));
    expect(outputs.o.value).toEqual(nestedMap(100, 's'));
    expect(outputs.maps.value).toEqual(nestedMap(100, 1));
    expect(outputs.calls.value).toEqual(nestedList(1, 1));
    const replanned = await clayOutput(dir, 'plan');
    expect(replanned).toContain('No changes.');
  });

  it('is refused at the opening one level deeper, however deep the value goes', async () => {
    // Each opening is on a line of its own, so the line number tells the level.
    await fs.writeFile(path.join(dir, 'main.clay'), `locals {\n  x = ${deep('[\n', '1', ']', 20_000)}\n}\n`, 'utf8');

    const refused = await failureIn(dir, 'plan');

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`Nested more than 100 levels deep\n\n  on main.clay line 102, in locals:\n\n  102: [\n${' '.repeat('  102: '.length)}^`);
  });
});

// Each local wraps the one before it in a list, so the value grows a level with each.
const chain = (links: number) => {
  const wrapping = Array.from({ length: links }, (_, step) => `  l${step + 1} = [local.l${step}]`);
  return `locals {\n  l0 = "s"\n${wrapping.join('\n')}\n}\noutput "last" { value = local.l${links} }\n`;
};

describe('a value worked out deeper than the parser takes', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-nesting-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is planned, applied and planned again as no change at the deepest the parser takes', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), chain(100), 'utf8');

    await clayOutput(dir, 'apply', '--yes');
    const outputs = JSON.parse(await clayOutput(dir, 'output', '--json')) as Record<string, { value: unknown }>;
    const replanned = await clayOutput(dir, 'plan');

    expect(outputs.last.value).toEqual(nestedList(100, 's'));
    expect(replanned).toContain('No changes.');
  });

  it.each([['validate'], ['plan'], ['apply', '--yes']])('is refused by %s at the local one level deeper, before anything is written', async (...command) => {
    await fs.writeFile(path.join(dir, 'main.clay'), chain(6000), 'utf8');

    const refused = await failureIn(dir, ...command);

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('Nested more than 100 levels deep\n\n  on main.clay line 103, in local "l101":');
    expect(refused.stderr).toContain(`\n${' '.repeat('  103:   l101 = '.length)}^`);
    await expect(fs.access(path.join(dir, 'clay.state.json'))).rejects.toThrow('ENOENT');
  });

  // Read as written, the variable is unknown of its type, so only the type is 101 levels deep.
  it('is refused where only its type is that deep', async () => {
    const config = `variable "v" {\n  type    = ${deep('list(', 'string', ')', 100)}\n  default = ${deep('[', '"s"', ']', 100)}\n}\nresource "local_file" "f" {\n  count   = 0\n  path    = "x"\n  content = [var.v]\n}\n`;
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

    const refused = await failureIn(dir, 'validate');

    expect(refused.stderr).toContain('Nested more than 100 levels deep\n\n  on main.clay line 8, in resource "local_file" "f":');
  });
});
