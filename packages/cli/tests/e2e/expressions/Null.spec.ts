import { types, UNKNOWN } from '@clay/provider';

import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { errorOf, orchestratorIn } from '../helpers';
import { start } from '../start';

const LATER = 'random_string.r.result';
const compared = (value: string) => `resource "random_string" "r" { length = 4 }
  output "o" { value = ${value} == null }`;

describe('null', () => {
  let dir: string;

  const newOrchestrator = () => orchestratorIn(dir);

  const apply = async (config: string) => {
    for await (const event of start(newOrchestrator(), config)) if (event.type === 'failed') throw event.error;
  };

  const planError = (config: string) => errorOf(() => newOrchestrator().plan(config));

  const attributes = async (address: string) => {
    const { resources } = await new LocalBackend(dir).read();
    return resources[address].attributes;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-null-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('leaves out an attribute set to null, and plans nothing after', async () => {
    const config = 'resource "null_resource" "n" { triggers = null }';
    await apply(config);

    expect(Object.keys(await attributes('null_resource.n'))).toEqual(['id']);
    const { actions } = await newOrchestrator().plan(config);
    expect(actions.map((action) => action.type)).toEqual(['NO_OP']);
  });

  // Dropped like any null, so the provider computes it.
  it('takes null for an attribute only the provider makes', async () => {
    await apply('resource "random_string" "r" {\n  length = 4\n  result = null\n}');

    const { result } = await attributes('random_string.r');
    expect(result).toHaveLength(4);
  });

  // Null is dropped, so null and absent read the same, both at plan and from state.
  it('reads an attribute set to null, or left out, as null', async () => {
    const config = `resource "null_resource" "a" { triggers = null }\nresource "null_resource" "b" {}
      output "set" { value = null_resource.a.triggers }\noutput "left" { value = null_resource.b.triggers }`;
    await apply(config);

    const state = await new LocalBackend(dir).read();
    const none = { value: null, type: types.map(types.dynamic) };
    expect(state.outputs).toEqual({ set: none, left: none });
    const plan = await newOrchestrator().plan(config);
    expect(plan.outputs).toEqual({});
  });

  it('leaves out an attribute a variable sets to null', async () => {
    await apply('variable "t" { default = null }\nresource "null_resource" "n" { triggers = var.t }');

    expect(Object.keys(await attributes('null_resource.n'))).toEqual(['id']);
  });

  it('refuses null for an attribute the resource requires, where it is written', async () => {
    const error = await planError(`resource "local_file" "f" {\n  path = null\n  content = "x"\n}`);

    expect(error.message).toBe('local_file requires "path"');
    expect(error.position).toMatchObject({ line: 2, column: 10 });
  });

  it('keeps null inside a map', async () => {
    await apply('resource "null_resource" "n" { triggers = { a = null, b = "x" } }');

    const { triggers } = await attributes('null_resource.n');
    expect(triggers).toEqual({ a: null, b: 'x' });
  });

  it('takes null as a module input', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'variable "text" {}\nresource "null_resource" "n" { triggers = { t = var.text } }', 'utf8');

    await apply('module "m" {\n  source = "./m"\n  text = null\n}');

    const { triggers } = await attributes('module.m.null_resource.n');
    expect(triggers).toEqual({ t: null });
  });

  it('takes null as the input of a variable that names a type', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'variable "size" {\n  type = number\n}\nresource "null_resource" "n" { triggers = { t = var.size } }', 'utf8');

    await apply('module "m" {\n  source = "./m"\n  size = null\n}');

    const { triggers } = await attributes('module.m.null_resource.n');
    expect(triggers).toEqual({ t: null });
  });

  it('writes an output of null to state', async () => {
    await apply('output "o" { value = null }');

    const { outputs } = await new LocalBackend(dir).read();
    expect(outputs).toEqual({ o: { value: null, type: types.dynamic } });
  });

  it.each([
    ['a read into it', 'content = var.x.y', 'var.x is null and cannot be read into'],
    ['a string it is joined into', 'content = "a ${var.x}"', 'var.x is null and cannot be joined into a string'],
  ])('refuses %s, where it is written', async (_, content, message) => {
    const error = await planError(`variable "x" { default = null }\nresource "local_file" "f" {\n  path = "f.txt"\n  ${content}\n}`);

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 4 });
  });

  it.each([
    ['count', 'count is a whole number from 0, not null'],
    ['for_each', 'for_each is a map, or a list or a set of strings, not null'],
  ])('refuses null as %s', async (argument, message) => {
    const error = await planError(`resource "null_resource" "n" {\n  ${argument} = null\n}`);

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 2 });
  });

  it.each([
    ['count', 'number', 'count is a whole number from 0, not null, and var.k, which it reads, is null'],
    ['for_each', 'map(string)', 'for_each is a map, or a list or a set of strings, not null, and var.k, which it reads, is null'],
  ])('names the reference that came to null as %s', async (argument, type, message) => {
    const error = await planError(`variable "k" {\n  type = ${type}\n  default = null\n}\nresource "null_resource" "n" {\n  ${argument} = var.k\n}`);

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 6 });
  });

  it.each([
    ['a for collection', 'list(string)', '[for i in var.k : i]', 'A for goes over a list, a tuple, a set, a map or an object, not null'],
    ['a for key', 'string', '{ for i in ["a"] : var.k => i }', 'A key in a for is a string, a number or a boolean, not null'],
    ['a function argument', 'string', 'length(var.k)', 'length takes a string, a list, a tuple, a set, a map or an object, not null'],
    ['an index', 'string', 'var.m[var.k]', 'An index is a number or a string, not null'],
  ])('names the reference that came to null as %s', async (_where, type, expression, message) => {
    const error = await planError(
      `variable "m" {\n  type = map(string)\n  default = { a = "x" }\n}\nvariable "k" {\n  type = ${type}\n  default = null\n}\noutput "o" {\n  value = ${expression}\n}`
    );

    expect(error.message).toBe(`${message}, and var.k, which it reads, is null`);
    expect(error.position).toMatchObject({ line: 10 });
  });

  it.each([
    ['a string with a value in it', `"a-${'${'}${LATER}}"`],
    ['a number worked out', `(length(${LATER}) + 1)`],
    ['a comparison', `(${LATER} == "a")`],
    ['a for', `[for x in tolist(toset([${LATER}])) : x]`],
    ['what upper gives', `upper(${LATER})`],
    ['what tolist makes of a set', `tolist(toset([${LATER}]))`],
    ['a condition between two values', `(${LATER} == "a" ? { a = "1" } : { a = "2" })`],
    ['a condition between a value and a string with one in it', `(${LATER} == "a" ? "b" : "a-${'${'}${LATER}}")`],
  ])('is not what the apply makes of %s, so the answer is known at plan', async (_, value) => {
    const { outputs } = await newOrchestrator().plan(compared(value));

    expect(outputs.o.new).toEqual({ value: false, type: types.bool });
  });

  it.each([
    ['an attribute a provider makes', LATER],
    ['a condition with a null side', `(${LATER} == "a" ? null : "b")`],
    ['one given as sensitive', `nonsensitive(sensitive(${LATER}))`],
    ['what lookup gives', `lookup({ a = null }, ${LATER}, "b")`],
  ])('may be what the apply makes of %s, so the answer waits for it', async (_, value) => {
    const { outputs } = await newOrchestrator().plan(compared(value));

    expect(outputs.o.new).toEqual({ value: UNKNOWN, type: types.bool });
  });

  const EITHER = `(${LATER} == "a" ? { a = sensitive("x"), b = "" } : { a = "", b = sensitive("y") })`;

  it.each([
    ['an object with a sensitive part, or a sensitive null', `(${LATER} == "a" ? { a = sensitive("x") } : sensitive(${LATER} == "b" ? { a = "q" } : null))`],
    ['an object sensitive somewhere, or a sensitive null', `(${LATER} == "a" ? ${EITHER} : sensitive(null))`],
    ['a part that is sensitive one way and null the other', `lookup(${LATER} == "a" ? { a = sensitive("x") } : { a = null }, "a", "d")`],
  ])('may be what the apply makes of %s, so the plan does not say it is not', async (_, value) => {
    // Through a second condition and back, as a value read twice.
    const twice = `(${LATER} == "c" ? ${value} : ${value})`;
    const { outputs } = await newOrchestrator().plan(compared(`nonsensitive(${twice})`));

    expect(outputs.o.new).toEqual({ value: UNKNOWN, type: types.bool });
  });

  // The side a known condition leaves is read by type only, so its index is not refused.
  it.each([
    ['a resource', 'output "o" { value = random_string.r == null ? [1][length("ab")] : 1 }'],
    [
      'every instance of a resource',
      'resource "null_resource" "n" { count = length(random_string.r.result) }\noutput "o" { value = null_resource.n == null ? [1][length("ab")] : 1 }',
    ],
    ['count.index', 'resource "null_resource" "n" {\n  count    = 1\n  triggers = { a = count.index == null ? [1][length("ab")] : 1 }\n}'],
    ['each.key', 'resource "null_resource" "n" {\n  for_each = ["a"]\n  triggers = { a = each.key == null ? [1][length("ab")] : 1 }\n}'],
    ['clay.workspace', 'output "o" { value = clay.workspace == null ? [1][length("ab")] : 1 }'],
  ])('is not what validate takes %s for', async (_, block) => {
    await expect(newOrchestrator().validate(`resource "random_string" "r" { length = 4 }\n${block}`)).resolves.toBeUndefined();
  });

  it('is not what the variable of a module is, where the call gives it a string with a value in it', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), 'variable "v" { type = string }\nresource "null_resource" "n" { count = var.v == null ? 1 : 2 }');

    const { actions } = await newOrchestrator().plan(`resource "random_string" "r" { length = 4 }\nmodule "m" {\n  source = "./m"\n  v      = "a-${'${'}${LATER}}"\n}`);

    expect(actions.filter(({ resourceType }) => resourceType === 'null_resource')).toHaveLength(2);
  });

  it('is not what a sensitive map given to merge is, where it is one side or the other of a condition', async () => {
    const either = `(${LATER} == "a" ? { a = "1" } : { a = "2" })`;
    const config = `resource "random_string" "r" { length = 4 }\noutput "o" { value = merge(sensitive(${either}), { b = "3" }) }`;

    await expect(newOrchestrator().plan(config)).rejects.toThrow('output "o" holds a sensitive value');
  });
});
