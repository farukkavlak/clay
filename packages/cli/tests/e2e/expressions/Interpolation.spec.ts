import { ExactNumber } from '@clay/provider';

import { ConfigError } from '@clay/parser';

import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn, placeOf } from '../helpers';
import { start } from '../start';

describe('a string with an interpolation', () => {
  let dir: string;

  const newOrchestrator = () => orchestratorIn(dir);

  const applied = async (config: string) => {
    for await (const event of start(newOrchestrator(), config)) if (event.type === 'failed') throw event.error;
    const state = await new LocalBackend(dir).read();
    return state.resources;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-interpolation-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is the value itself when the whole string is one interpolation', async () => {
    const config = `
      variable "n" { default = 8 }
      variable "tags" { default = ["a", "b"] }
      resource "random_string" "s" { length = "\${var.n}" }
      resource "null_resource" "t" { triggers = { tags = "\${var.tags}" } }
    `;

    const resources = await applied(config);

    expect(resources['random_string.s'].attributes.length).toEqual(ExactNumber.parse('8'));
    expect(resources['null_resource.t'].attributes.triggers).toEqual({ tags: ['a', 'b'] });
  });

  it('passes a map from state through whole, keys named type and value included', async () => {
    const config = `
      resource "null_resource" "a" { triggers = { type = "a", value = "b" } }
      resource "null_resource" "b" { triggers = "\${null_resource.a.triggers}" }
    `;

    const resources = await applied(config);

    expect(resources['null_resource.b'].attributes.triggers).toEqual({ type: 'a', value: 'b' });
  });

  it('is text when there is text around the interpolation', async () => {
    const config = `
      variable "n" { default = 8 }
      resource "local_file" "f" { path = "${path.join(dir, 'f.txt')}" content = "n=\${var.n}" }
    `;

    const resources = await applied(config);

    expect(resources['local_file.f'].attributes.content).toBe('n=8');
  });

  it('joins any value written inside an interpolation, a string holding its own included', async () => {
    const config = `
      variable "n" { default = 8 }
      resource "local_file" "f" { path = "${path.join(dir, 'f.txt')}" content = "\${var.n / 2}-\${var.n > 4 ? "big" : "small"}-\${"n\${var.n}"}" }
    `;

    const resources = await applied(config);

    expect(resources['local_file.f'].attributes.content).toBe('4-big-n8');
  });

  // The parser turns `$${` into text, so the engine never reads it as a reference.
  it('writes an escape as what it stands for, and $${ as text', async () => {
    const config = `resource "local_file" "f" { path = "${path.join(dir, 'f.txt')}" content = "a\\tb\\nprice $\${price}" }`;

    await applied(config);

    expect(await fs.readFile(path.join(dir, 'f.txt'), 'utf8')).toBe('a\tb\nprice ${price}');
  });

  // Each error must name the block that reads the list and point at the reference.
  it.each([
    ['a resource', 'resource "null_resource" "t" { triggers = { label = "tags: ${var.tags}" } }', 'resource "null_resource" "t"', 62],
    ['an output', 'output "o" { value = "tags: ${var.tags}" }', 'output "o"', 31],
    ['a module input', 'module "m" { source = "./m" text = "tags: ${var.tags}" }', 'module "m"', 45],
    ['a data source', 'data "local_file" "f" { path = "tags: ${var.tags}" }', 'data "local_file" "f"', 41],
  ])('refuses to join a list into text in %s, and says which block reads it', async (_, block, declaration, column) => {
    await fs.mkdir(path.join(dir, 'm'), { recursive: true });
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'variable "text" {}', 'utf8');
    const config = `variable "tags" { default = ["a", "b"] }\n${block}`;

    const planned = newOrchestrator().plan(config);

    await expect(planned).rejects.toBeInstanceOf(ConfigError);
    await expect(planned).rejects.toMatchObject({
      message: 'var.tags is a tuple and cannot be joined into a string',
      block: declaration,
      position: { file: 'main.clay', line: 2, column },
    });
  });

  it('names a call read into that cannot be joined into text', async () => {
    const planned = newOrchestrator().plan('output "o" { value = "x${tolist([["a"]])[0]}" }');

    await expect(planned).rejects.toMatchObject({ message: 'tolist(...)[0] is a tuple and cannot be joined into a string' });
  });

  // An error about one reference in a string points at that reference, not the string, whichever step of reading it fails.
  it.each([
    ['one that is not declared', '"a ${var.tags} b ${var.nope}"', 'variable "nope" is not defined', 'var.nope'],
    ['one that reads a key a list does not have', '"a ${var.tags.x}"', 'var.tags is a tuple and has no key "x"', 'var.tags.x'],
    ['an index past the end of a list', '"a ${var.tags[0]} b ${var.tags[5]}"', 'var.tags has no item [5]: it holds 2', 'var.tags[5]'],
    ['a key a map does not have', '"a ${var.map.nope}"', 'var.map has no key "nope"', 'var.map.nope'],
    ['a null', '"a ${var.none}"', 'var.none is null and cannot be joined into a string', 'var.none'],
    ['an instance a resource does not make', '"a ${null_resource.each["zz"].id}"', 'null_resource.each has no instance ["zz"], only ["a"]', 'null_resource.each["zz"]'],
    ['a key a module output does not have', '"a ${module.m.o.nope}"', 'module.m.o has no key "nope"', 'module.m.o.nope'],
    ['an operation on a value it does not take', '"a ${var.map.a + 1}"', '+ takes a number, and "x" is not a number', 'var.map.a + 1'],
  ])('points at the reference in a string for %s', async (_, text, message, needle) => {
    await fs.mkdir(path.join(dir, 'm'), { recursive: true });
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'output "o" { value = { a = "x" } }', 'utf8');
    const config = [
      'variable "tags" { default = ["a", "b"] }',
      'variable "map" { default = { a = "x" } }',
      'variable "none" { default = null }',
      'module "m" { source = "./m" }',
      'resource "null_resource" "each" { for_each = { a = "x" } }',
      `resource "null_resource" "t" { triggers = { label = ${text} } }`,
    ].join('\n');

    const planned = newOrchestrator().plan(config);

    await expect(planned).rejects.toBeInstanceOf(ConfigError);
    await expect(planned).rejects.toMatchObject({ message: expect.stringContaining(message) as string, position: { file: 'main.clay', ...placeOf(config, needle) } });
  });

  // An interpolation makes the source a template, not a string, so the source check refuses it.
  it('refuses a module source with an interpolation', async () => {
    await expect(newOrchestrator().plan('variable "v" { default = "m" }\nmodule "m" { source = "./${var.v}" }')).rejects.toMatchObject({
      message: 'Module "m" is missing a valid "source" attribute.',
      position: { file: 'main.clay', line: 2, column: 23 },
      block: 'module "m"',
    });
  });
});
