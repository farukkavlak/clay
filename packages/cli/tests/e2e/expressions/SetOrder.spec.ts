import { CreateRequest, kit, planFromSchema, PlannedChange, PlanRequest, Provider, Schema, types, UNKNOWN, UpdateRequest } from '@clay/provider';
import { parsePlanFile, serializePlan } from '@clay/planner';
import { localProvider } from '@clay/provider-local';
import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { displayPlan } from '../../../src/showPlan';
import { errorOf, orchestratorIn } from '../helpers';
import { start } from '../start';

const reversed = (value: unknown) => (Array.isArray(value) ? [...value].reverse() : value);

/** Holds `members` (set of strings), `order` (list of strings) and `groups` (set of sets), and returns them reordered, as a remote API may. */
class PoolProvider implements Provider {
  readonly name: string = 'pool_provider';
  readonly resources = ['pool'];
  readonly dataSources = ['pool'];

  async getSchema(): Promise<Schema> {
    return {
      id: { type: types.string, computed: true, kept: true },
      members: { type: types.set(types.string) },
      order: { type: types.list(types.string) },
      groups: { type: types.set(types.set(types.dynamic)) },
    };
  }

  async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    const change = planFromSchema(await this.getSchema(), request);
    return { ...change, after: { ...change.after, members: reversed(change.after.members) } };
  }

  async validate(): Promise<void> {}

  async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return { ...prior, members: reversed(prior.members) };
  }

  async create(_type: string, { planned }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...planned, id: 'pool', members: reversed(planned.members) };
  }

  async update(_type: string, { planned }: UpdateRequest): Promise<Record<string, unknown>> {
    return { ...planned, members: reversed(planned.members) };
  }

  async delete(): Promise<void> {}

  async getDataSourceSchema(): Promise<Schema> {
    return { names: { type: types.list(types.string), required: true }, members: { type: types.set(types.string), computed: true } };
  }

  async validateDataSource(): Promise<void> {}

  async readDataSource(_type: string, inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    return { ...inputs, members: inputs.names };
  }
}

/** Reads `a` removed and `x` added, as if changed outside Clay. */
class ChangedPool extends PoolProvider {
  override readonly name: string = 'changed_pool';
  override async read(type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const read = await super.read(type, prior);
    const members = Array.isArray(read?.members) ? read.members.filter((member) => member !== 'a') : [];
    return { ...read, members: [...members, 'x'] };
  }
}

class RegroupingPool extends PoolProvider {
  override readonly name: string = 'regrouping_pool';
  override async plan(type: string, request: PlanRequest): Promise<PlannedChange> {
    const change = await super.plan(type, request);
    return { ...change, after: { ...change.after, groups: reversed(change.after.groups) } };
  }
}

const pool = (members: string) => `resource "pool" "p" { members = ${members} }`;

const withOutput = (members: string) => `${pool(members)}\noutput "m" { value = pool.p.members }`;

const reading = (attribute: string, members: string, order: string) =>
  `resource "pool" "p" {\n  members = ${members}\n  order = ${order}\n}\noutput "m" { value = pool.p.${attribute} }`;

describe('a set attribute', () => {
  let dir: string;

  const newOrchestrator = (poolProvider: Provider = new PoolProvider()) => {
    const engine = orchestratorIn(dir, localProvider(kit, { root: dir }), poolProvider);
    return engine;
  };

  const apply = async (config: string) => {
    for await (const event of start(newOrchestrator(), config)) if (event.type === 'failed') throw event.error;
  };

  const file = (content: string) => `resource "local_file" "f" { path = "${path.join(dir, 'f.txt')}" content = ${content} }`;

  const planError = (config: string) => errorOf(() => newOrchestrator().plan(config));

  const members = async () => {
    const { resources } = await new LocalBackend(dir).read();
    return resources['pool.p'].attributes.members;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-set-order-'));
    await fs.mkdir(path.join(dir, 'm'));
  });

  /** Round-trips the plan through a file, as `apply plan.json` would, and returns what the CLI prints. */
  const shown = async (config: string, poolProvider?: Provider) => {
    const saved = parsePlanFile(serializePlan(await newOrchestrator(poolProvider).plan(config), { 'main.clay': config }, 'default'), 'plan.json');
    const printed: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => printed.push(stripVTControlCharacters(args.join(' '))));
    displayPlan(saved);
    return printed.join('\n').split('\n');
  };

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('plans nothing when its members are written in another order', async () => {
    await apply(pool('["a", "b"]'));

    const { actions } = await newOrchestrator().plan(pool('["b", "a"]'));

    expect(actions.map((action) => action.type)).toEqual(['NO_OP']);
  });

  // The provider returns the members reversed, so they are taken as a set, not compared in order.
  it('takes members a provider returns in another order, and plans nothing after', async () => {
    await apply(pool('["a", "b", "c"]'));

    expect(await members()).toEqual(['a', 'b', 'c']);
    const { actions } = await newOrchestrator().plan(pool('["a", "b", "c"]'));
    expect(actions.map((action) => action.type)).toEqual(['NO_OP']);
  });

  // The same for update, which also returns them reversed.
  it('takes members an update returns in another order, and plans nothing after', async () => {
    await apply(pool('["a", "b"]'));

    await apply(pool('["a", "b", "c"]'));

    expect(await members()).toEqual(['a', 'b', 'c']);
    const { actions } = await newOrchestrator().plan(pool('["a", "b", "c"]'));
    expect(actions.map((action) => action.type)).toEqual(['NO_OP']);
  });

  // The provider returns `members` as undefined when it was not set.
  it('takes a name a provider gives no value as one it left out', async () => {
    await apply('resource "pool" "p" { order = ["a"] }');

    const { resources } = await new LocalBackend(dir).read();
    expect(resources['pool.p'].attributes).toEqual({ id: 'pool', order: ['a'] });
  });

  it('holds a member written twice once', async () => {
    await apply(pool('["b", "a", "b"]'));

    expect(await members()).toEqual(['a', 'b']);
  });

  // An unknown member may become anything, so the set keeps its known members and the unknown after them.
  it('keeps a set whose member is not known yet, with the members it knows', async () => {
    const { actions } = await newOrchestrator().plan(`resource "random_string" "r" { length = 4 }\n${pool('[random_string.r.result, "a"]')}`);

    expect(actions.find((action) => action.resourceType === 'pool')?.after?.members).toEqual(['a', UNKNOWN]);
  });

  // pool.q's id becomes "pool", which p already has, so the set ends with one member where the plan showed two.
  it('applies a member the plan did not know that comes to one it has', async () => {
    await apply(`resource "pool" "q" { members = [] }\n${pool('[pool.q.id, "pool"]')}`);

    expect(await members()).toEqual(['pool']);
  });

  // pool.q's id sorts before "z", so members must be compared by value, not position.
  it('applies, from a saved plan, a member the plan did not know that sorts before one it knew', async () => {
    const config = `resource "pool" "q" { members = [] }\n${pool('["z", pool.q.id]')}`;
    const saved = parsePlanFile(serializePlan(await newOrchestrator().plan(config), { 'main.clay': config }, 'default'), 'plan.json');

    for await (const event of newOrchestrator().runPlan(saved, config)) if (event.type === 'failed') throw event.error;

    expect(await members()).toEqual(['pool', 'z']);
  });

  // Neither group is fully known, so they cannot be sorted by value, but they still get a fixed order.
  it('takes members known in part that a provider plans in another order', async () => {
    const config = `resource "pool" "q" {\n  members = []\n  groups = []\n}\nresource "pool" "p" {\n  members = []\n  groups = [["z", pool.q.id], ["a", pool.q.id]]\n}`;

    const { actions } = await newOrchestrator(new RegroupingPool()).plan(config);

    expect(actions.find((action) => action.name === 'p')?.after?.groups).toEqual([
      ['a', UNKNOWN],
      ['z', UNKNOWN],
    ]);
  });

  it('refuses for_each over a set with a member not known yet', async () => {
    const error = await planError(
      `resource "random_string" "r" { length = 4 }\n${pool('["a", random_string.r.result]')}\nresource "null_resource" "n" { for_each = pool.p.members }`
    );

    expect(error.message).toBe('for_each must be known when planning: a member reads a value only an apply makes, and a set names its instances by its members');
  });

  it('applies a member the plan did not know', async () => {
    await apply(`resource "random_string" "r" { length = 4 }\n${pool('["a", random_string.r.result]')}`);

    expect(await members()).toEqual(expect.arrayContaining(['a', expect.stringMatching(/^.{4}$/)]));
  });

  it('is read from a data source in its own order', async () => {
    await apply(`data "pool" "d" { names = ["b", "a"] }\noutput "m" { value = data.pool.d.members }`);

    const { outputs } = await new LocalBackend(dir).read();
    expect(outputs).toEqual({ m: { value: ['a', 'b'], type: types.set(types.string) } });
  });

  it('refuses a map where it takes a set', async () => {
    await expect(newOrchestrator().plan(pool('{ a = "1" }'))).rejects.toThrow('members is an object, where pool takes a set');
  });

  // Members are stored sorted, so an index would shift whenever a member is added.
  it('refuses an index into it, where it is written', async () => {
    const error = await planError(`${pool('["web", "api"]')}\n${file('pool.p.members[0]')}`);

    expect(error.message).toBe('pool.p.members is a set and has no item [0]: its members have no order');
    expect(error.position).toMatchObject({ line: 2 });
  });

  it('refuses an index into one in state', async () => {
    await apply(pool('["web", "api"]'));

    const error = await planError(`${pool('["web", "api"]')}\n${file('pool.p.members[0]')}`);

    expect(error.message).toBe('pool.p.members is a set and has no item [0]: its members have no order');
  });

  it('refuses a key into it', async () => {
    const error = await planError(`${pool('["web", "api"]')}\n${file('pool.p.members["web"]')}`);

    expect(error.message).toBe('pool.p.members is a set and has no key "web"');
  });

  it('refuses an index into one a data source reads', async () => {
    const error = await planError(`data "pool" "d" { names = ["b", "a"] }\n${file('data.pool.d.members[0]')}`);

    expect(error.message).toBe('data.pool.d.members is a set and has no item [0]: its members have no order');
    expect(error.position).toMatchObject({ line: 2 });
  });

  // The schema does not cross the module call, so the value must carry its own type.
  it('refuses an index into one a module input carries', async () => {
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), `variable "members" {}\n${file('var.members[0]')}`, 'utf8');

    const error = await planError(`${pool('["web", "api"]')}\nmodule "m" { source = "./m" members = pool.p.members }`);

    expect(error.message).toBe('var.members is a set and has no item [0]: its members have no order');
    expect(error.position).toMatchObject({ line: 2 });
  });

  it('refuses an index into one a module output carries', async () => {
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), `${pool('["web", "api"]')}\noutput "members" { value = pool.p.members }`, 'utf8');

    const error = await planError(`module "m" { source = "./m" }\n${file('module.m.members[0]')}`);

    expect(error.message).toBe('module.m.members is a set and has no item [0]: its members have no order');
    expect(error.position).toMatchObject({ line: 2 });
  });

  it('goes where a list is taken as its members in order', async () => {
    await apply(`${pool('["b", "a"]')}\nresource "pool" "q" {\n  members = []\n  order = pool.p.members\n}`);

    const { resources } = await new LocalBackend(dir).read();
    expect(resources['pool.q'].attributes.order).toEqual(['a', 'b']);
  });

  // pool.q's id sorts before "z", so the list has no order until apply knows every member.
  it('applies a list taken from a set whose member the plan did not know', async () => {
    await apply(`resource "pool" "q" { members = [] }\n${pool('["z", pool.q.id]')}\nresource "pool" "o" {\n  members = []\n  order = pool.p.members\n}`);

    const { resources } = await new LocalBackend(dir).read();
    expect(resources['pool.o'].attributes.order).toEqual(['pool', 'z']);
  });

  it('applies a set whose member the plan did not know where any value is taken', async () => {
    await apply(`resource "pool" "q" { members = [] }\n${pool('["z", pool.q.id]')}\nresource "null_resource" "n" { triggers = { m = pool.p.members } }`);

    const { resources } = await new LocalBackend(dir).read();
    expect(resources['null_resource.n'].attributes.triggers).toEqual({ m: ['pool', 'z'] });
  });

  // The value is unknown at plan, but its type is known to be string.
  it('refuses, at plan, a value not known yet of a type the attribute does not take', async () => {
    const error = await planError(`resource "pool" "q" { members = [] }\nresource "pool" "o" {\n  members = []\n  order = pool.q.id\n}`);

    expect(error.message).toBe('order is a string, where pool takes a list');
    expect(error.position).toMatchObject({ line: 4 });
  });

  it('goes into a data source as its members in order', async () => {
    await apply(`data "pool" "d" { names = ["b", "a"] }\ndata "pool" "e" { names = data.pool.d.members }\noutput "names" { value = data.pool.e.names }`);

    const { outputs } = await new LocalBackend(dir).read();
    expect(outputs).toEqual({ names: { value: ['a', 'b'], type: types.list(types.string) } });
  });

  it('plans no change to an output that holds the same members', async () => {
    const config = `${pool('["b", "a"]')}\noutput "m" { value = pool.p.members }`;
    await apply(config);

    const { outputs } = await newOrchestrator().plan(config);

    expect(outputs).toEqual({});
  });

  it('refuses to be joined into a string', async () => {
    const error = await planError(`${pool('["web", "api"]')}\n${file('"members: ${pool.p.members}"')}`);

    expect(error.message).toBe('pool.p.members is a set and cannot be joined into a string');
    expect(error.position).toMatchObject({ line: 2 });
  });

  it('writes a set of sets to state as lists', async () => {
    await apply(`resource "pool" "p" {\n  members = []\n  groups = [["c"], ["b", "a"]]\n}\noutput "g" { value = pool.p.groups }`);

    const { outputs } = await new LocalBackend(dir).read();
    expect(outputs).toEqual({ g: { value: [['a', 'b'], ['c']], type: types.set(types.set(types.dynamic)) } });
  });

  it('gives for_each one instance for each member', async () => {
    await apply(`${pool('["b", "a"]')}\nresource "null_resource" "n" {\n  for_each = pool.p.members\n  triggers = { name = each.value }\n}`);

    const { resources } = await new LocalBackend(dir).read();
    expect(
      Object.keys(resources)
        .filter((key) => key.startsWith('null_resource'))
        .sort()
    ).toEqual(['null_resource.n["a"]', 'null_resource.n["b"]']);
  });

  it('shows the members a plan adds, not the whole set', async () => {
    await apply(pool('["a", "b"]'));

    const lines = await shown(pool('["a", "b", "c"]'));

    expect(lines).toEqual(expect.arrayContaining(['      members:', '        + "c"', '        (2 unchanged)']));
  });

  it('shows a member not known yet as one it adds', async () => {
    await apply(pool('["a", "b"]'));

    const lines = await shown(`resource "random_string" "r" { length = 4 }\n${pool('["a", random_string.r.result]')}`);

    const at = lines.indexOf('      members:');
    expect(lines.slice(at, at + 4)).toEqual(['      members:', '        - "b"', '        + (known after apply)', '        (1 unchanged)']);
  });

  it('shows a set it had none of whole, and a list whole, having no members to compare', async () => {
    await apply('resource "pool" "p" { order = ["a", "b"] }');

    const lines = await shown('resource "pool" "p" {\n  members = ["a"]\n  order = ["b", "a"]\n}');

    expect(lines).toEqual(expect.arrayContaining(['      members: (none) -> ["a"]', '      order: ["a","b"] -> ["b","a"]']));
  });

  it('shows a set not known yet whole, having no members to compare', async () => {
    await apply(pool('["a"]'));

    const lines = await shown(`resource "random_string" "r" { length = 4 }\n${pool('random_string.r.result == "" ? [] : ["a"]')}`);

    expect(lines).toContain('      members: ["a"] -> (known after apply)');
  });

  it('shows the members changed outside Clay, removed first', async () => {
    await apply(pool('["a", "b"]'));

    const lines = await shown(pool('["b", "x"]'), new ChangedPool());

    const at = lines.indexOf('  ~ pool.p was changed outside Clay');
    expect(lines.slice(at + 1, at + 5)).toEqual(['      members:', '        - "a"', '        + "x"', '        (1 unchanged)']);
  });

  it('shows the members an output loses and gains, not the whole set', async () => {
    await apply(withOutput('["a", "b"]'));

    const lines = await shown(withOutput('["b", "c"]'));

    const at = lines.indexOf('  ~ m:');
    expect(lines.slice(at, at + 4)).toEqual(['  ~ m:', '      - "a"', '      + "c"', '      (1 unchanged)']);
  });

  it('shows an output that comes to a set whole, having no members before to compare', async () => {
    const lines = await shown(withOutput('["b", "a"]'));

    expect(lines).toContain('  + m = ["a","b"]');
  });

  // The values print the same, so without the types the line would look like no change.
  it('shows an output whose members stay and whose type changes by the types', async () => {
    const config = reading('members', '["a", "b"]', '["a", "b"]');
    await apply(reading('order', '["a", "b"]', '["a", "b"]'));

    const planned = await newOrchestrator().plan(config);
    const lines = await shown(config);

    expect(planned.actions.map((action) => action.type)).toEqual(['NO_OP']);
    expect(lines).toContain('  ~ m = ["a","b"] (list(string) -> set(string))');
  });

  it('shows a list that becomes a set with other members whole, since a list has an order to lose', async () => {
    await apply(reading('order', '["b", "c"]', '["b", "a"]'));

    const lines = await shown(reading('members', '["b", "c"]', '["b", "a"]'));

    expect(lines).toContain('  ~ m = ["b","a"] -> ["b","c"]');
  });

  it('keeps the type of an output through a saved plan and into state', async () => {
    const config = withOutput('["b", "a"]');
    const saved = parsePlanFile(serializePlan(await newOrchestrator().plan(config), { 'main.clay': config }, 'default'), 'plan.json');

    for await (const event of newOrchestrator().runPlan(saved, config)) if (event.type === 'failed') throw event.error;

    const kept = { value: ['a', 'b'], type: types.set(types.string) };
    expect(saved.outputs).toEqual({ m: { old: undefined, new: kept } });
    const state = await new LocalBackend(dir).read();
    expect(state.outputs).toEqual({ m: kept });
  });
});
