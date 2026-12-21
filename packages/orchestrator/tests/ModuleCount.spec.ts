import { planFromSchema, Provider, Schema, types } from '@clay/provider';
import { Address } from '@clay/core';
import { LocalBackend, StateManager } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { apply } from './apply';
import { engineOn, TestEngine } from './engine';

const schema: Schema = { value: { type: types.string } };

const recorder: Provider = {
  name: 'recorder',
  resources: ['rec'],
  dataSources: [],
  getSchema: async () => schema,
  plan: async (_, request) => planFromSchema(schema, request),
  validate: async () => {},
  read: async (_, prior) => prior,
  getDataSourceSchema: async () => ({}),
  validateDataSource: async () => {},
  readDataSource: async () => ({}),
  create: async (_, { config }) => config,
  update: async (_, { config }) => config,
  delete: async () => {},
};

function orchestrator(dir: string, files: Record<string, string>): TestEngine {
  const engine = engineOn(new StateManager(new LocalBackend(dir)), files);
  engine.registerProvider(recorder);
  return engine;
}

const modules = (extra = '') => ({
  'm/main.clay': `
    variable "text" {}
    resource "rec" "a" {
      count = 2
      value = "\${var.text}-\${count.index}"
    }
    resource "rec" "e" {
      for_each = { k = "v" }
      value = "\${each.value}"
    }
    module "o" { source = "./o" }
    module "n" {
      source = "./n"
      text = "\${module.o.out}"
    }
    resource "rec" "c" { value = "\${module.n.out}-\${rec.a[1].value}" }
    ${extra}
  `,
  'm/o/main.clay': `
    resource "rec" "r" { value = "o" }
    output "out" { value = "\${rec.r.value}" }
  `,
  'm/n/main.clay': `
    variable "text" {}
    resource "rec" "s" { value = "\${var.text}" }
    output "out" { value = "\${var.text}-n" }
  `,
});

const root = (top: string) => `
  resource "rec" "top" { value = "${top}" }
  module "m" {
    source = "./m"
    count = 2
    text = "\${rec.top.value}"
  }
`;

describe('a module called with count', () => {
  let dir: string;

  const stored = () => new LocalBackend(dir).read();

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-module-instances-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('plans and applies every instance of the blocks in it, each reading its own instance', async () => {
    await apply(orchestrator(dir, modules()), root('top'));

    const { resources } = await stored();
    const values = Object.fromEntries(Object.entries(resources).map(([address, resource]) => [address, resource.attributes.value]));
    expect(values).toEqual({
      'rec.top': 'top',
      'module.m[0].rec.a[0]': 'top-0',
      'module.m[0].rec.a[1]': 'top-1',
      'module.m[0].rec.e["k"]': 'v',
      'module.m[0].rec.c': 'o-n-top-1',
      'module.m[0].module.o.rec.r': 'o',
      'module.m[0].module.n.rec.s': 'o',
      'module.m[1].rec.a[0]': 'top-0',
      'module.m[1].rec.a[1]': 'top-1',
      'module.m[1].rec.e["k"]': 'v',
      'module.m[1].rec.c': 'o-n-top-1',
      'module.m[1].module.o.rec.r': 'o',
      'module.m[1].module.n.rec.s': 'o',
    });
  });

  it('gives a resource in each instance of the module the count that instance reads, and reads them all in that instance alone', async () => {
    const files = {
      'm/main.clay': `
        variable "n" {}
        resource "rec" "a" {
          count = var.n
          value = "a"
        }
        resource "rec" "all" { value = "\${length(rec.a)}" }
      `,
    };

    await apply(orchestrator(dir, files), 'module "m" {\n  source = "./m"\n  count = 2\n  n = count.index + 1\n}');

    const { resources } = await stored();
    expect(Object.keys(resources).filter((address) => address.includes('rec.a['))).toEqual(['module.m[0].rec.a[0]', 'module.m[1].rec.a[0]', 'module.m[1].rec.a[1]']);
    expect([resources['module.m[0].rec.all'].attributes.value, resources['module.m[1].rec.all'].attributes.value]).toEqual(['1', '2']);
  });

  // Each instance reads its own inputs and outputs, so a second plan is a no-op.
  it('plans no change once applied', async () => {
    await apply(orchestrator(dir, modules()), root('top'));

    const { actions } = await orchestrator(dir, modules()).plan(root('top'));

    expect(actions.filter((action) => action.type !== 'NO_OP').map((action) => Address.of(action).toString())).toEqual([]);
  });

  it('keeps what an instance read from its own instance of the module only, so a delete waits on nothing in another', async () => {
    await apply(orchestrator(dir, modules()), root('top'));

    const { resources } = await stored();
    expect(resources['module.m[1].rec.c'].dependencies).toEqual(['module.m[1].module.o.rec.r', 'module.m[1].rec.a']);
    expect(resources['module.m[0].rec.a[0]'].dependencies).toEqual(['rec.top']);
    // Sibling modules share their caller's instance.
    expect(resources['module.m[1].module.n.rec.s'].dependencies).toEqual(['module.m[1].module.o.rec.r']);
  });

  // Every instance must plan against the changed value, not the one in state.
  it('plans an input fed by a changing resource with the value it changes to, in every instance', async () => {
    await apply(orchestrator(dir, modules()), root('top'));

    const { actions } = await orchestrator(dir, modules()).plan(root('changed'));

    const byAddress = new Map(actions.map((action) => [Address.of(action).toString(), action]));
    for (const address of ['module.m[0].rec.a[0]', 'module.m[1].rec.a[0]']) {
      expect(byAddress.get(address)?.type, address).toBe('UPDATE');
      expect(byAddress.get(address)?.changes?.value.new, address).toBe('changed-0');
    }
  });

  it('refuses an index past the count of a block in an instance of the module', async () => {
    const reading = modules('resource "rec" "d" { value = "${rec.a[5].value}" }');

    await expect(orchestrator(dir, reading).plan(root('top'))).rejects.toThrow('rec.a has 2 instances, [0] to [1]');
  });

  it('refuses a key for_each does not give to a block in an instance of the module', async () => {
    const reading = modules('resource "rec" "d" { value = "${rec.e["x"].value}" }');

    await expect(orchestrator(dir, reading).plan(root('top'))).rejects.toThrow('rec.e has no instance ["x"], only ["k"]');
  });
});
