import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn } from '../helpers';
import { start } from '../start';

const VARIABLES = `
  variable "unset" {
    default   = null
    sensitive = true
  }
  variable "secret" {
    default   = "s3cret"
    sensitive = true
  }
`;
const UNSET = `${VARIABLES}\nresource "null_resource" "a" { triggers = var.unset }\n`;
const IS_UNSET = 'null_resource.a.triggers == null';
const COUNT = 'count is sensitive: the number of instances shows what it is';

describe('an attribute given a sensitive value its resource may not hold', () => {
  let dir: string;

  const engine = () => orchestratorIn(dir);
  const planned = async (config: string) => {
    const { actions } = await engine().plan(config);
    return actions.map(({ type, resourceType, name, key }) => [type, resourceType, name, key]);
  };
  const file = (content: string, lifecycle = '') => `${VARIABLES}\nresource "local_file" "f" {\n  path    = "${path.join(dir, 'f.txt')}"\n  content = ${content}\n${lifecycle}}\n`;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unheld-secret-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a count', `resource "null_resource" "b" { count = ${IS_UNSET} ? 1 : 0 }`, 0],
    ['a for_each', `resource "null_resource" "b" { for_each = ${IS_UNSET} ? ["x"] : ["y"] }`, 'x'],
    ['a count that reads it through a local', `locals { unset = ${IS_UNSET} }\nresource "null_resource" "b" { count = local.unset ? 1 : 0 }`, 0],
  ])('takes %s from one given null, which sets nothing', async (_, block, key) => {
    await engine().validate(`${UNSET}${block}`);

    expect(await planned(`${UNSET}${block}`)).toContainEqual(['CREATE', 'null_resource', 'b', key]);
  });

  it('takes a count from one written null', async () => {
    const config = `resource "null_resource" "a" { triggers = sensitive(null) }\nresource "null_resource" "b" { count = ${IS_UNSET} ? 1 : 0 }`;

    expect(await planned(config)).toContainEqual(['CREATE', 'null_resource', 'b', 0]);
  });

  it.each([
    ['content', '[content]'],
    ['all', 'all'],
  ])('takes a count from one whose change is ignored by %s, which keeps the value it had', async (_, ignored) => {
    for await (const event of start(engine(), file('"ab"'))) if (event.type === 'failed') throw event.error;
    const config = `${file('sensitive("s3cret")', `  lifecycle { ignore_changes = ${ignored} }\n`)}resource "null_resource" "b" { count = length(local_file.f.content) }`;

    expect(await planned(config)).toContainEqual(['CREATE', 'null_resource', 'b', 1]);
  });

  it('still refuses a count from the sensitive value it holds', async () => {
    const config = `${file('var.secret')}resource "null_resource" "b" { count = length(local_file.f.content) }`;

    await expect(engine().validate(config)).rejects.toThrow(COUNT);
    await expect(engine().plan(config)).rejects.toThrow(COUNT);
  });

  // Nothing but the check of what is written reads a module with no instance.
  it.each([
    ['a required one, which cannot be null', 'path    = var.secret\n  content = "x"', 'path'],
    ['one beside another whose change is ignored', 'path    = "f"\n  content = sensitive("s3cret")\n  lifecycle { ignore_changes = [path] }', 'content'],
  ])('refuses a count from %s, where the module makes no instance', async (_, attributes, read) => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(
      path.join(dir, 'm', 'main.clay'),
      `${VARIABLES}resource "local_file" "f" {\n  ${attributes}\n}\nresource "null_resource" "b" { count = length(local_file.f.${read}) }`,
      'utf8'
    );

    await expect(engine().plan('module "m" {\n  source = "./m"\n  count  = 0\n}')).rejects.toThrow(COUNT);
  });
});

describe('an expression that may drop the sensitive value it reads', () => {
  const DROPS = `
  variable "key" {
    default   = "k"
    sensitive = true
  }
  variable "map" {
    type      = map(string)
    default   = null
    sensitive = true
  }
  variable "list" {
    type      = list(string)
    default   = null
    sensitive = true
  }
  variable "none" { default = [] }
`;
  const INNER = `
  variable "o" { type = object({ a = optional(list(string), ["x", "y"]) }) }
  resource "null_resource" "b" { count = length(var.o.a) }
`;
  let dir: string;

  const engine = () => orchestratorIn(dir);
  const keys = async (config: string) => {
    const { actions } = await engine().plan(config);
    return actions.map(({ key }) => key);
  };
  const counted = (value: string) => `${DROPS}resource "null_resource" "b" { count = length(${value}) }`;
  const given = (value: string) => `${DROPS}module "m" {\n  source = "./m"\n  o      = ${value}\n}`;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-dropped-secret-'));
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), INNER, 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a for with a sensitive key, over an empty list', counted('{ for x in var.none : var.key => x }'), []],
    ['a for with a sensitive if, over an empty list', counted('[for x in var.none : x if var.key == "k"]'), []],
    ['a merge that leaves out a sensitive null', counted('merge(var.map, { a = "1" })'), [0]],
    ['a default taken for a sensitive null', given('{ a = var.list }'), [0, 1]],
    ['a default taken for a sensitive null either side of a condition gives', given('var.none == [] ? { a = var.list } : { a = var.list }'), [0, 1]],
  ])('takes a count from %s', async (_, config, made) => {
    await engine().validate(config);

    expect(await keys(config)).toEqual(made);
  });

  it.each([
    ['a for with a sensitive key, over an item', counted('{ for x in ["a"] : var.key => x }')],
    ['a for with a sensitive if, over an item', counted('[for x in ["a"] : x if var.key == "k"]')],
    ['a merge with a sensitive map', counted('merge(sensitive({ b = "2" }), { a = "1" })')],
    ['a sensitive value given in place of a default', given('{ a = sensitive(["z"]) }')],
  ])('still refuses a count from %s', async (_, config) => {
    await expect(engine().plan(config)).rejects.toThrow(COUNT);
  });
});
