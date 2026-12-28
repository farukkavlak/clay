import { CreateRequest, Identity, kit, planFromSchema, PlannedChange, PlanRequest, Provider, Schema, Type, types, UNKNOWN, UpdateRequest } from '@clay/provider';
import { localProvider } from '@clay/provider-local';
import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn } from '../helpers';
import { start } from '../start';

/** Plans the label as configured, then upper-cases it and adds a value it never planned. */
class LoudProvider implements Provider {
  readonly name: string = 'loud_provider';
  readonly resources = ['loud'];
  readonly dataSources: string[] = [];

  async getSchema(): Promise<Schema> {
    return { label: { type: types.string, required: true } };
  }

  async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    return planFromSchema(await this.getSchema(), request);
  }

  async validate(): Promise<void> {}

  async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return prior;
  }

  async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    return { label: String(config.label).toUpperCase(), volume: 'high' };
  }

  async update(_type: string, _request: UpdateRequest): Promise<Record<string, unknown>> {
    return {};
  }

  async delete(): Promise<void> {}

  async getDataSourceSchema(): Promise<Schema> {
    return {};
  }

  async validateDataSource(): Promise<void> {}

  async readDataSource(): Promise<Record<string, unknown>> {
    return {};
  }
}

/** Creates as told and reads back its input plus `extra`. */
class EchoProvider extends LoudProvider {
  override readonly name: string = 'echo_provider';
  override readonly resources = ['echo'];

  constructor(private extra: Record<string, unknown> = {}) {
    super();
  }

  override async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    return config;
  }

  override async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return { ...prior, ...this.extra };
  }
}

/** A data source that returns what it is told to. */
class DataReader extends LoudProvider {
  override readonly name: string = 'data_reader';
  override readonly resources: string[] = [];
  override readonly dataSources = ['vague'];

  constructor(
    private returned: Record<string, unknown>,
    private schema: Schema = { content: { type: types.string, computed: true } }
  ) {
    super();
  }

  override async getDataSourceSchema(): Promise<Schema> {
    return this.schema;
  }

  override async readDataSource(): Promise<Record<string, unknown>> {
    return this.returned;
  }
}

/** Declares `note` and never sets it. */
class NotelessProvider extends LoudProvider {
  override readonly name: string = 'noteless_provider';
  override readonly resources = ['noteless'];

  override async getSchema(): Promise<Schema> {
    return { label: { type: types.string, required: true }, note: { type: types.string, computed: true, optional: true } };
  }

  override async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...config, note: undefined };
  }

  override async update(_type: string, { config }: UpdateRequest): Promise<Record<string, unknown>> {
    return { ...config, note: undefined };
  }
}

/** Marks a non-computed value `kept`. */
class MuddledEcho extends EchoProvider {
  override readonly name: string = 'muddled_echo';
  override async getSchema(): Promise<Schema> {
    return { label: { type: types.string, required: true, kept: true } };
  }
}

/** Plans its id from the name, then creates it with another. */
class MisnamingProvider extends LoudProvider {
  override readonly name: string = 'misnaming_provider';
  override readonly resources = ['named'];

  override async getSchema(): Promise<Schema> {
    return { name: { type: types.string, required: true }, id: { type: types.string, computed: true, kept: true } };
  }

  override async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    const { after, replace } = planFromSchema(await this.getSchema(), request);
    return { after: { ...after, id: request.config.name }, replace };
  }

  override async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...config, id: `${String(config.name)}-123` };
  }
}

class MistypingProvider extends LoudProvider {
  override readonly name: string = 'mistyping_provider';
  override async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    const { after, replace } = planFromSchema(await this.getSchema(), request);
    return { after: { ...after, label: [after.label] }, replace };
  }
}

/** Plans a different id every time. */
class FickleProvider extends MisnamingProvider {
  override readonly name: string = 'fickle_provider';
  private plans = 0;

  override async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    const { after, replace } = planFromSchema(await this.getSchema(), request);
    this.plans += 1;
    return { after: { ...after, id: `plan-${this.plans}` }, replace };
  }
}

function nestedList(levels: number): unknown {
  let value: unknown = 'x';
  for (let level = 0; level < levels; level++) value = [value];
  return value;
}

function nestedListType(levels: number): Type {
  let type: Type = types.string;
  for (let level = 0; level < levels; level++) type = types.list(type);
  return type;
}

/** Plans `out` as `planned` and makes it as `made`, however deep either is. */
class DeepProvider extends LoudProvider {
  override readonly name: string = 'deep_provider';
  override readonly resources = ['deep'];

  constructor(
    private planned: unknown,
    private made: unknown = planned
  ) {
    super();
  }

  override async getSchema(): Promise<Schema> {
    return { label: { type: types.string, required: true }, out: { type: types.dynamic, computed: true } };
  }

  override async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    const { after, replace } = planFromSchema(await this.getSchema(), request);
    return { after: { ...after, out: this.planned }, replace };
  }

  override async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...config, out: this.made };
  }

  override async update(_type: string, { config }: UpdateRequest): Promise<Record<string, unknown>> {
    return { ...config, out: this.made };
  }
}

/** Gives `extra` a default nested `levels` deep. */
class DeepDefaultEcho extends EchoProvider {
  override readonly name: string = 'deep_default_echo';
  constructor(private levels: number) {
    super();
  }

  override async getSchema(): Promise<Schema> {
    return { label: { type: types.string, required: true }, extra: { type: types.dynamic, default: nestedList(this.levels) } };
  }
}

/** Gives its label a list type nested `levels` deep. */
class DeepSchemaEcho extends EchoProvider {
  override readonly name: string = 'deep_schema_echo';
  constructor(private levels: number) {
    super();
  }

  override async getSchema(): Promise<Schema> {
    return { label: { type: nestedListType(this.levels), required: true } };
  }
}

describe('what an apply returns, held to the plan', () => {
  let dir: string;
  let file: string;

  const config = () => `
    resource "loud" "a" { label = "quiet" }
    resource "local_file" "copy" {
      path = "${file}"
      content = loud.a.label
    }
  `;

  const newOrchestrator = () => orchestratorIn(dir, localProvider(kit, { root: dir }), new LoudProvider());

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-apply-result-'));
    file = path.join(dir, 'copy.txt');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('stops the run at a resource its provider made otherwise than planned, and keeps what it made in state, tainted', async () => {
    const failures: Error[] = [];
    for await (const event of start(newOrchestrator(), config())) if (event.type === 'failed') failures.push(event.error);

    expect(failures.map(({ message }) => message)).toEqual([
      'loud returned what the plan did not show, which is a bug in the provider:\n  label = "QUIET", where the plan showed "quiet"\n  volume = "high", which the plan did not have',
    ]);
    const state = await new LocalBackend(dir).read();
    expect(state.resources['loud.a']).toMatchObject({ attributes: { label: 'QUIET', volume: 'high' }, tainted: true });
    expect(Object.keys(state.resources)).toEqual(['loud.a']);
    await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' });

    // No refresh: a read gives back the value outside the schema, which the refresh refuses.
    const plan = await newOrchestrator().plan(config(), { refresh: false });
    expect(plan.actions.map(({ type, name }) => `${type} ${name}`)).toEqual(['REPLACE a', 'CREATE copy']);
  });

  it('stops the run at a resource made with an id other than the plan showed', async () => {
    const engine = orchestratorIn(dir, new MisnamingProvider());

    const failures: Error[] = [];
    for await (const event of start(engine, 'resource "named" "a" { name = "logs" }')) if (event.type === 'failed') failures.push(event.error);

    expect(failures.map(({ message }) => message)).toEqual([
      'named returned what the plan did not show, which is a bug in the provider:\n  id = "logs-123", where the plan showed "logs"',
    ]);
  });
});

describe('the plan made again at apply', () => {
  let dir: string;

  const failuresOf = async (config: string, ...providers: Provider[]) => {
    const engine = orchestratorIn(dir, localProvider(kit, { root: dir }));
    for (const provider of providers) engine.registerProvider(provider);

    const failures: string[] = [];
    for await (const event of start(engine, config)) if (event.type === 'failed') failures.push(event.error.message);
    return failures;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-final-plan-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // The name is unknown at plan, so only the plan at apply knows the id.
  it('holds what the apply returns to what the provider plans once the values are known', async () => {
    const failures = await failuresOf(
      `
        resource "random_string" "n" { length = 4 }
        resource "named" "a" { name = random_string.n.result }
      `,
      new MisnamingProvider()
    );

    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/^named returned what the plan did not show, which is a bug in the provider:\n {2}id = "(\w{4})-123", where the plan showed "\1"$/);
  });

  it('stops before anything is made when the provider plans at apply what the plan did not show', async () => {
    const failures = await failuresOf('resource "named" "a" { name = "logs" }', new FickleProvider());

    expect(failures).toEqual(['named planned at apply what the plan did not show, which is a bug in the provider:\n  id = "plan-2", where the plan showed "plan-1"']);
    const state = await new LocalBackend(dir).read();
    expect(state.resources).toEqual({});
  });

  it('makes a file whose path is known only at apply, with its path as its id', async () => {
    const failures = await failuresOf(
      `
        resource "random_string" "n" { length = 4 }
        resource "local_file" "a" {
          path    = "${dir}/\${random_string.n.result}.txt"
          content = "hi"
        }
      `
    );

    expect(failures).toEqual([]);
    const state = await new LocalBackend(dir).read();
    const { attributes } = state.resources['local_file.a'];
    expect(attributes.id).toBe(attributes.path);
    expect(await fs.readFile(String(attributes.id), 'utf8')).toBe('hi');
  });
});

describe('what a refresh reads, held to what a resource can hold', () => {
  let dir: string;

  const newOrchestrator = (echo: EchoProvider) => orchestratorIn(dir, echo);

  const apply = async (config: string) => {
    for await (const event of start(newOrchestrator(new EchoProvider()), config)) if (event.type === 'failed') throw event.error;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-read-result-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a name the provider made up', { volume: 'high' }, 'volume = "high", which the schema does not have'],
    ['a value not known', { label: UNKNOWN }, 'label is not known; a read returns every value'],
  ])('refuses %s, at the resource', async (_, extra, line) => {
    const config = 'resource "echo" "a" { label = "a" }';
    await apply(config);

    await expect(newOrchestrator(new EchoProvider(extra)).plan(config)).rejects.toThrow(
      `echo.a: echo read what the resource cannot hold, which is a bug in the provider:\n  ${line}`
    );
  });

  // An undefined value counts as absent, so it is not an unknown name.
  it('takes a name the read gives no value as one it left out', async () => {
    const config = 'resource "echo" "a" { label = "a" }';
    await apply(config);

    const { actions } = await newOrchestrator(new EchoProvider({ volume: undefined })).plan(config);

    expect(actions.map((action) => action.type)).toEqual(['NO_OP']);
  });

  it('refuses a value of another type than its schema names, at the resource', async () => {
    const config = 'resource "echo" "a" { label = "a" }';
    await apply(config);

    await expect(newOrchestrator(new EchoProvider({ label: ['a'] })).plan(config)).rejects.toThrow(
      'echo.a: echo read what its schema does not hold, which is a bug in the provider: label is a list, where its type is a string'
    );
  });
});

const noteless = (label: string) => `resource "noteless" "a" { label = "${label}" }\noutput "note" { value = noteless.a.note }`;

describe('a name an apply returns with no value', () => {
  let dir: string;

  const newOrchestrator = () => orchestratorIn(dir, new NotelessProvider());

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-valueless-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // The output reads the apply's result in the same run, before the state file drops it.
  it.each([
    ['a create', []],
    ['an update', ['old']],
  ])('is a name %s left out, read as null in the same run', async (_, before) => {
    for (const label of [...before, 'new']) for await (const event of start(newOrchestrator(), noteless(label))) if (event.type === 'failed') throw event.error;

    const state = await new LocalBackend(dir).read();
    expect(state.resources['noteless.a'].attributes).toEqual({ label: 'new' });
    expect(state.outputs).toEqual({ note: { value: null, type: types.string } });
    const plan = await newOrchestrator().plan(noteless('new'));
    expect(plan.actions.map((action) => action.type)).toEqual(['NO_OP']);
  });
});

describe('what a provider plans, held to its schema', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-plan-result-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('refuses a value of another type than its schema names, at the resource', async () => {
    const engine = orchestratorIn(dir, new MistypingProvider());

    await expect(engine.plan('\nresource "loud" "a" { label = "a" }')).rejects.toMatchObject({
      message: 'loud planned what its schema does not hold, which is a bug in the provider: label is a list, where its type is a string',
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });
});

describe('what a data source reads', () => {
  let dir: string;

  const plan = (reader: DataReader) => {
    const engine = orchestratorIn(dir, reader);
    return engine.plan('\ndata "vague" "v" {}');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-data-result-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a value not known', { content: UNKNOWN }, 'content is not known; a read returns every value'],
    ['a name its schema does not have', { content: 'x', size: 'big' }, 'size = "big", which the schema does not have'],
  ])('refuses %s, at the data block', async (_, returned, line) => {
    await expect(plan(new DataReader(returned))).rejects.toMatchObject({
      message: `vague read what the data source cannot hold, which is a bug in the provider:\n  ${line}`,
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  it('takes a name the read gives no value as one it left out', async () => {
    await expect(plan(new DataReader({ content: 'x', size: undefined }))).resolves.toMatchObject({ actions: [] });
  });

  // Absent, undefined and null all read the same.
  it.each([
    ['leaves out', {}],
    ['gives no value', { content: undefined }],
    ['gives null', { content: null }],
  ])('reads as null a name its schema has that the read %s', async (_, returned) => {
    const engine = orchestratorIn(dir, new DataReader(returned));

    const { outputs } = await engine.plan('data "vague" "v" {}\noutput "content" { value = data.vague.v.content }');

    expect(outputs).toEqual({ content: { old: undefined, new: { value: null, type: types.string } } });
  });

  it('refuses a name its schema does not have, where it is read', async () => {
    const engine = orchestratorIn(dir, new DataReader({ content: 'x' }));

    await expect(engine.plan('data "vague" "v" {}\noutput "size" { value = data.vague.v.size }')).rejects.toThrow('Attribute "size" not found on data source "data.vague.v"');
  });

  it('refuses a value of another type than its schema names, at the data block', async () => {
    await expect(plan(new DataReader({ content: ['x'] }))).rejects.toMatchObject({
      message: 'vague read what its schema does not hold, which is a bug in the provider: content is a list, where its type is a string',
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  it('refuses a schema that says when to remake it, at the data block, before it is read', async () => {
    const reader = new DataReader({ content: UNKNOWN }, { content: { type: types.string, computed: true, forceNew: true } });

    await expect(plan(reader)).rejects.toMatchObject({
      message: 'data source vague marks content forceNew, but only a resource can be forceNew, which is a bug in the provider',
      position: { file: 'main.clay', line: 2, column: 1 },
      block: 'data "vague" "v"',
    });
  });
});

describe('a schema a provider gives', () => {
  let dir: string;

  const newOrchestrator = (echo: EchoProvider) => orchestratorIn(dir, echo);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-schema-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const refused = 'echo keeps label, which it does not compute; only a computed value can be kept, which is a bug in the provider';

  it('is refused where it keeps a value it does not compute, at the resource', async () => {
    await expect(newOrchestrator(new MuddledEcho()).plan('\nresource "echo" "a" { label = "a" }')).rejects.toMatchObject({
      message: refused,
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  // Dropped from the configuration, so only the refresh asks for the schema.
  it('is refused the same way when the refresh reads it', async () => {
    const config = 'resource "echo" "a" { label = "a" }';
    for await (const event of start(newOrchestrator(new EchoProvider()), config)) if (event.type === 'failed') throw event.error;

    await expect(newOrchestrator(new MuddledEcho()).plan('')).rejects.toThrow(`echo.a: ${refused}`);
  });
});

const tooDeep = (type: string, did: string, name: string) => `${type} ${did} what Clay cannot hold, which is a bug in the provider:\n  ${name} is nested more than 100 levels deep`;

// Every walk over a value recurses, so the depth is refused where the value enters, past where the stack would overflow.
describe('a value a provider gives nested too deep', () => {
  let dir: string;

  const newOrchestrator = (provider: Provider) => orchestratorIn(dir, provider);

  const apply = async (provider: Provider, config: string) => {
    const failures: Error[] = [];
    for await (const event of start(newOrchestrator(provider), config)) if (event.type === 'failed') failures.push(event.error);
    return failures;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-deep-result-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is kept in state and planned again as no change at 100 levels', async () => {
    const config = 'resource "deep" "a" { label = "a" }';

    expect(await apply(new DeepProvider(nestedList(100)), config)).toEqual([]);

    const state = await new LocalBackend(dir).read();
    expect(state.resources['deep.a'].attributes.out).toEqual(nestedList(100));
    const plan = await newOrchestrator(new DeepProvider(nestedList(100))).plan(config);
    expect(plan.actions.map((action) => action.type)).toEqual(['NO_OP']);
  });

  it.each([101, 20_000])('is refused at the resource when planned %i levels deep', async (levels) => {
    await expect(newOrchestrator(new DeepProvider(nestedList(levels))).plan('\nresource "deep" "a" { label = "a" }')).rejects.toMatchObject({
      message: tooDeep('deep', 'planned', 'out'),
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  // The object exists, so state keeps it to be destroyed, but without what it could not read back.
  it('stops the run when made deeper than planned, and keeps the object in state without that value', async () => {
    const failures = await apply(new DeepProvider(UNKNOWN, nestedList(20_000)), 'resource "deep" "a" { label = "a" }');

    expect(failures.map(({ message }) => message)).toEqual([tooDeep('deep', 'returned', 'out')]);
    const state = await new LocalBackend(dir).read();
    expect(state.resources['deep.a'].attributes).toEqual({ label: 'a' });
  });

  it('stops the run when updated deeper than planned, and keeps the value before it in state', async () => {
    expect(await apply(new DeepProvider('x'), 'resource "deep" "a" { label = "a" }')).toEqual([]);

    const failures = await apply(new DeepProvider(UNKNOWN, nestedList(20_000)), 'resource "deep" "a" { label = "b" }');

    expect(failures.map(({ message }) => message)).toEqual([tooDeep('deep', 'returned', 'out')]);
    const state = await new LocalBackend(dir).read();
    expect(state.resources['deep.a'].attributes).toEqual({ label: 'b', out: 'x' });
  });

  it('is refused at the resource when a refresh reads it', async () => {
    const config = 'resource "echo" "a" { label = "a" }';
    expect(await apply(new EchoProvider(), config)).toEqual([]);

    await expect(newOrchestrator(new EchoProvider({ volume: nestedList(101) })).plan(config)).rejects.toThrow(`echo.a: ${tooDeep('echo', 'read', 'volume')}`);
  });

  it('is refused at the data block when a data source reads it', async () => {
    await expect(newOrchestrator(new DataReader({ content: nestedList(101) })).plan('\ndata "vague" "v" {}')).rejects.toMatchObject({
      message: tooDeep('vague', 'read', 'content'),
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  it.each([101, 20_000])('is refused at the resource as a schema type %i levels deep', async (levels) => {
    await expect(newOrchestrator(new DeepSchemaEcho(levels)).plan('\nresource "echo" "a" { label = "a" }')).rejects.toMatchObject({
      message: 'echo gives label a type that is nested more than 100 levels deep, which is a bug in the provider',
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  it.each([101, 20_000])('is refused at the resource as a schema default %i levels deep', async (levels) => {
    await expect(newOrchestrator(new DeepDefaultEcho(levels)).plan('\nresource "echo" "a" { label = "a" }')).rejects.toMatchObject({
      message: 'echo gives extra a default that is nested more than 100 levels deep, which is a bug in the provider',
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });
});

/**
 * An echo that gives `given` where `method` answers; `definition` puts it in place of one attribute's definition, `after` in place of what a
 * plan gives after, and `replace` in place of the paths to replace. A create reports what it made, `given` under `made`, before it returns.
 */
class ShapelessProvider extends EchoProvider {
  override readonly name: string = 'shapeless';
  override readonly dataSources = ['vague'];
  readonly importable = ['echo'];

  constructor(
    private method: string,
    private given: unknown
  ) {
    super();
  }

  private give<T>(method: string, value: T): T {
    return (method === this.method ? this.given : value) as T;
  }

  override async getSchema(): Promise<Schema> {
    const schema = await super.getSchema();
    return this.give('getSchema', this.method === 'definition' ? { ...schema, note: this.given as Schema[string] } : schema);
  }

  async getConfigSchema(): Promise<Schema> {
    return this.give('getConfigSchema', {});
  }

  override async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    const change = planFromSchema(await super.getSchema(), request);
    if (this.method === 'after' || this.method === 'replace') return { ...change, [this.method]: this.given } as PlannedChange;
    return this.give('plan', change);
  }

  override async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return this.give('read', prior);
  }

  override async create(_type: string, { config, made }: CreateRequest): Promise<Record<string, unknown>> {
    made?.(this.give('made', config));
    if (this.method === 'made') throw new Error('no luck');
    return this.give('create', config);
  }

  override async update(_type: string, { config }: UpdateRequest): Promise<Record<string, unknown>> {
    return this.give('update', config);
  }

  override async getDataSourceSchema(): Promise<Schema> {
    return this.give('getDataSourceSchema', { content: { type: types.string, computed: true } });
  }

  override async readDataSource(): Promise<Record<string, unknown>> {
    return this.give('readDataSource', { content: 'x' });
  }

  async identify(_type: string, { label }: Record<string, unknown>): Promise<Identity | undefined> {
    return this.give('identify', { key: `echo ${String(label)}`, name: `the echo ${String(label)}` });
  }

  async importResource(_type: string, id: string): Promise<Record<string, unknown> | null> {
    return this.give('importResource', { label: id });
  }
}

const MAY_HAVE_MADE = '\nThe create may have made one that is not in the state. Look for it before the next apply, and import or remove it.';

/** A list type of itself. */
const TURTLES: Record<string, unknown> = { kind: 'list' };
TURTLES.element = TURTLES;

const ECHO = '\nresource "echo" "a" { label = "a" }';

describe('what a provider gives that is no object', () => {
  let dir: string;

  const engine = (method: string, given: unknown) => orchestratorIn(dir, new ShapelessProvider(method, given));

  const failures = async (method: string, given: unknown, config: string): Promise<string[]> => {
    const failed: string[] = [];
    for await (const event of start(engine(method, given), config)) if (event.type === 'failed') failed.push(event.error.message);
    return failed;
  };

  const applied = async (config: string) => expect(await failures('', null, config)).toEqual([]);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-shapeless-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a resource schema', 'getSchema', null, ECHO, 'echo gives no schema, which is a bug in the provider'],
    ['an attribute of a schema', 'definition', null, ECHO, 'echo gives note no definition, which is a bug in the provider'],
    ['a flag of a schema', 'definition', { type: types.string, computed: 'yes' }, ECHO, 'echo gives note a computed that is no boolean, which is a bug in the provider'],
    [
      'a type of a schema that holds itself',
      'definition',
      { type: TURTLES },
      ECHO,
      'echo gives note a type that is nested more than 100 levels deep, which is a bug in the provider',
    ],
    ['a plan', 'plan', undefined, ECHO, 'echo planned no object, which is a bug in the provider'],
    ['what a plan gives after', 'after', null, ECHO, 'echo planned no object, which is a bug in the provider'],
    ['a plan with no list of paths to replace', 'replace', 'label', ECHO, 'echo planned a replace that is no list of paths, which is a bug in the provider'],
    ['an identity', 'identify', 'echo a', ECHO, 'echo identified no object, which is a bug in the provider'],
    ['an identity with no key', 'identify', { name: 'the echo a' }, ECHO, 'echo gave an identity with no key or name, which is a bug in the provider'],
    ['an identity with no name', 'identify', { key: 'echo a' }, ECHO, 'echo gave an identity with no key or name, which is a bug in the provider'],
    ['a data source schema', 'getDataSourceSchema', null, '\ndata "vague" "v" {}', 'data source vague gives no schema, which is a bug in the provider'],
    ['a data source read', 'readDataSource', null, '\ndata "vague" "v" {}', 'vague read no object, which is a bug in the provider'],
    ['an import', 'importResource', undefined, '\nimport {\n  to = echo.a\n  id = "a"\n}' + ECHO, 'echo imported no object, which is a bug in the provider'],
  ])('refuses %s, where it is asked for', async (_, method, given, config, message) => {
    await expect(engine(method, given).plan(config)).rejects.toMatchObject({ message, position: { file: 'main.clay', line: 2, column: 1 } });
  });

  it('refuses a provider configuration schema, though no block asks for one', async () => {
    await expect(engine('getConfigSchema', null).plan(ECHO)).rejects.toThrow('provider "shapeless" gives no schema, which is a bug in the provider');
  });

  it('refuses a read at the refresh, at the resource', async () => {
    await applied(ECHO);

    await expect(engine('read', undefined).plan(ECHO)).rejects.toThrow('echo.a: echo read no object, which is a bug in the provider');
  });

  it('stops the run at a create, and keeps the object it said it made, tainted', async () => {
    expect(await failures('create', null, ECHO)).toEqual(['echo returned no object, which is a bug in the provider']);

    const state = await new LocalBackend(dir).read();
    expect(state.resources['echo.a']).toMatchObject({ attributes: { label: 'a' }, tainted: true });
  });

  it.each([
    ['a string', 'str'],
    ['nothing', null],
  ])('stops the run at a create that reports it made %s, and keeps nothing', async (_, given) => {
    expect(await failures('made', given, ECHO)).toEqual([`no luck\necho reported it made no object, which is a bug in the provider${MAY_HAVE_MADE}`]);

    const state = await new LocalBackend(dir).read();
    expect(state.resources).toEqual({});
  });

  it('stops the run at an update that gives a value not known, and keeps the one before it', async () => {
    await applied(ECHO);

    expect(await failures('update', { label: UNKNOWN }, ECHO.replace('label = "a"', 'label = "b"'))).toEqual([
      'echo returned what the plan did not show, which is a bug in the provider:\n  label is not known; an apply returns every value',
    ]);
    const state = await new LocalBackend(dir).read();
    expect(state.resources['echo.a'].attributes).toEqual({ label: 'a' });
  });

  it('keeps the mark of a value an update leaves as it was, and only of that, where the block gives it as sensitive no more', async () => {
    const secret = '\nvariable "s" {\n  default   = "old"\n  sensitive = true\n}\nresource "echo" "a" { label = var.s }';
    await applied(secret);

    await failures('update', { label: 10n }, ECHO);

    const state = await new LocalBackend(dir).read();
    expect(state.resources['echo.a']).toMatchObject({ attributes: { label: 'old' }, sensitive: [['label']] });

    await failures('update', { label: 10n }, secret.replace('old', 'new'));
    const again = await new LocalBackend(dir).read();
    expect(again.resources['echo.a'].sensitive).toEqual([['label']]);

    await fs.rm(path.join(dir, 'clay.state.json'));
    await applied(secret);
    await applied(ECHO);

    const { resources } = await new LocalBackend(dir).read();
    expect(resources['echo.a'].attributes).toEqual({ label: 'a' });
    expect(resources['echo.a'].sensitive).toBeUndefined();
  });

  it('stops the run at an update, and keeps the object as it was', async () => {
    await applied(ECHO);

    expect(await failures('update', null, ECHO.replace('label = "a"', 'label = "b"'))).toEqual(['echo returned no object, which is a bug in the provider']);
    const state = await new LocalBackend(dir).read();
    expect(state.resources['echo.a'].attributes).toEqual({ label: 'a' });
  });
});

const holdingItself = () => {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value;
};

/** Holds the values given, and one whose reading throws. */
const throwing = (name: string, values: Record<string, unknown> = {}) =>
  Object.defineProperty({ ...values }, name, {
    enumerable: true,
    get: () => {
      throw new TypeError('x is undefined');
    },
  });

const cannotHold = (did: string, problem: string) => `${did} what Clay cannot hold, which is a bug in the provider:\n  extra ${problem}`;
const noValue = (did: string, kind: string) => `${did} what its schema does not hold, which is a bug in the provider: extra is ${kind}, which is no value Clay holds`;

/** Small, though it stands for a map of 2 ** 40 texts. */
const doubled = Array.from({ length: 40 }).reduce<unknown>((inner) => ({ a: inner, b: inner }), 'x');

const UNHELD: [string, unknown, (did: string) => string][] = [
  ['a BigInt', 10n, (did) => noValue(did, 'a bigint')],
  ['an object that holds itself', holdingItself(), (did) => cannotHold(did, 'is nested more than 100 levels deep')],
  ['a map too large to walk', doubled, (did) => cannotHold(did, 'is larger than 64 MB')],
  ['an object whose reading throws', throwing('part'), (did) => cannotHold(did, 'cannot be read')],
  ['an object of a class', new Date(0), (did) => noValue(did, 'a object')],
  ['a number JSON does not have', Number.NaN, (did) => noValue(did, 'a JavaScript number')],
];

const IMPORT = '\nimport {\n  to = echo.a\n  id = "a"\n}' + ECHO;

describe.each(UNHELD)('%s a provider gives', (_, extra, problem) => {
  let dir: string;

  const engine = (method: string, given: unknown) => orchestratorIn(dir, new ShapelessProvider(method, given));

  const failures = async (method: string, given: unknown, config: string): Promise<string[]> => {
    const failed: string[] = [];
    for await (const event of start(engine(method, given), config)) if (event.type === 'failed') failed.push(event.error.message);
    return failed;
  };

  const kept = async () => {
    const { resources } = await new LocalBackend(dir).read();
    return resources['echo.a'];
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unheld-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('stops the run at a create, and the object is in state without it, tainted', async () => {
    expect(await failures('create', { label: 'a', extra }, ECHO)).toEqual([problem('echo returned')]);

    const { attributes, tainted } = await kept();
    expect({ attributes, tainted }).toEqual({ attributes: { label: 'a' }, tainted: true });
  });

  it('is left out of the object a create that failed said it made', async () => {
    expect(await failures('made', { label: 'a', extra }, ECHO)).toEqual(['no luck']);

    const { attributes, tainted } = await kept();
    expect({ attributes, tainted }).toEqual({ attributes: { label: 'a' }, tainted: true });
  });

  it('stops the run at an update, and the state holds what else was updated', async () => {
    expect(await failures('', null, ECHO)).toEqual([]);

    expect(await failures('update', { label: 'b', extra }, ECHO.replace('label = "a"', 'label = "b"'))).toEqual([problem('echo returned')]);
    const { attributes } = await kept();
    expect(attributes).toEqual({ label: 'b' });
  });

  it('leaves the value before an update in state, so the object can still be found', async () => {
    expect(await failures('update', { label: extra }, ECHO)).toEqual([]);

    const [failure] = await failures('update', { label: extra }, ECHO.replace('label = "a"', 'label = "b"'));

    expect(failure).toMatch(/^echo returned what /);
    const { attributes } = await kept();
    expect(attributes).toEqual({ label: 'a' });
  });

  it.each([
    ['a plan', 'after', ECHO, 'echo planned'],
    ['a data source read', 'readDataSource', '\ndata "vague" "v" {}', 'vague read'],
  ])('is refused in %s, where it is asked for', async (_, method, config, did) => {
    await expect(engine(method, { label: 'a', extra }).plan(config)).rejects.toMatchObject({ message: problem(did), position: { file: 'main.clay', line: 2, column: 1 } });
  });

  it('is refused at the refresh, at the resource', async () => {
    expect(await failures('', null, ECHO)).toEqual([]);

    await expect(engine('read', { label: 'a', extra }).plan(ECHO)).rejects.toThrow(`echo.a: ${problem('echo read')}`);
  });
});

describe('an answer that cannot be read', () => {
  let dir: string;

  const { proxy: gone, revoke } = Proxy.revocable({}, {});
  revoke();

  const engine = (method: string, given: unknown) => orchestratorIn(dir, new ShapelessProvider(method, given));

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unread-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a plan', 'plan', throwing('after', { replace: [] }), ECHO, 'echo planned an object that cannot be read, which is a bug in the provider'],
    ['what a plan gives after', 'after', gone, ECHO, 'echo planned an object that cannot be read, which is a bug in the provider'],
    ['the paths a plan replaces', 'replace', [gone], ECHO, 'echo planned a replace that is no list of paths, which is a bug in the provider'],
    ['an identity', 'identify', throwing('key', { name: 'the echo a' }), ECHO, 'echo gave an identity with no key or name, which is a bug in the provider'],
    ['an import', 'importResource', throwing('extra', { label: 'a' }), IMPORT, cannotHold('echo imported', 'cannot be read')],
  ])('is refused as %s, where it is asked for', async (_, method, given, config, message) => {
    await expect(engine(method, given).plan(config)).rejects.toMatchObject({
      message,
      position: { file: 'main.clay', line: 2, column: 1 },
    });
  });

  it('stops the run at a create that reports it made one, and says why the create failed', async () => {
    const failed: Error[] = [];
    for await (const event of start(engine('made', gone), ECHO)) if (event.type === 'failed') failed.push(event.error);

    expect(failed).toMatchObject([
      { message: `no luck\necho reported it made an object that cannot be read, which is a bug in the provider${MAY_HAVE_MADE}`, cause: { cause: { message: 'no luck' } } },
    ]);
  });

  it('is not met by the read of an import, which is given a copy', async () => {
    let reads = 0;
    const once = Object.defineProperty({}, 'label', {
      enumerable: true,
      get: () => {
        reads += 1;
        if (reads > 1) throw new TypeError('x is undefined');
        return 'a';
      },
    });

    const plan = await engine('importResource', once).plan(IMPORT);

    expect(plan.actions.map(({ type }) => type)).toEqual(['NO_OP']);
  });
});

/** An answer of a class, with its id behind a getter. */
class Server {
  readonly #id = 'i-1';

  constructor(readonly label: unknown) {}

  get id(): string {
    return this.#id;
  }
}

/** Answers a create and an update with what `answer` makes of the label, and first reports `made` where one is given. */
class ServerProvider extends LoudProvider {
  override readonly name: string = 'server_provider';
  override readonly resources = ['server'];

  constructor(
    private answer: (label: unknown) => unknown,
    private made?: { object: unknown }
  ) {
    super();
  }

  override async getSchema(): Promise<Schema> {
    return { label: { type: types.string, required: true }, id: { type: types.string, computed: true, kept: true } };
  }

  override async create(_type: string, { config, made }: CreateRequest): Promise<Record<string, unknown>> {
    if (this.made) made(this.made.object as Record<string, unknown>);
    return this.answer(config.label) as Record<string, unknown>;
  }

  override async update(_type: string, { config }: UpdateRequest): Promise<Record<string, unknown>> {
    return this.answer(config.label) as Record<string, unknown>;
  }
}

const refuse = () => {
  throw new Error('no luck');
};

describe('an object of a class a provider answers with', () => {
  const NOT_PLAIN = 'server returned an object that is not a plain one, which is a bug in the provider';
  let dir: string;

  const apply = async (provider: Provider, label = 'a') => {
    const failed: string[] = [];
    for await (const event of start(orchestratorIn(dir, provider), `resource "server" "s" { label = "${label}" }`)) if (event.type === 'failed') failed.push(event.error.message);
    return failed;
  };
  const kept = async () => {
    const { resources } = await new LocalBackend(dir).read();
    return Object.values(resources).map(({ attributes, tainted }) => ({ attributes, tainted }));
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-instance-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('stops the run at a create, and what the schema names of it is in state, tainted', async () => {
    expect(await apply(new ServerProvider((label) => new Server(label)))).toEqual([NOT_PLAIN]);

    expect(await kept()).toEqual([{ attributes: { label: 'a', id: 'i-1' }, tainted: true }]);
  });

  it('is kept where a create reports it made one and then fails, with why it failed', async () => {
    expect(await apply(new ServerProvider(refuse, { object: new Server('a') }))).toEqual(['no luck']);

    expect(await kept()).toEqual([{ attributes: { label: 'a', id: 'i-1' }, tainted: true }]);
  });

  it('is kept where what the create reported before is no object', async () => {
    expect(await apply(new ServerProvider((label) => new Server(label), { object: null }))).toEqual([NOT_PLAIN]);

    expect(await kept()).toEqual([{ attributes: { label: 'a', id: 'i-1' }, tainted: true }]);
  });

  it.each([
    ['an instance', (label: unknown) => new Server(label), { id: 'i-2', label: 'b' }, { label: 'a', id: 'i-1' }],
    ['an instance with no id', (label: unknown) => Object.create({ label }), { id: 'i-2', label: 'b' }, { label: 'a', id: 'i-2' }],
    ['an instance, after a report of nothing', (label: unknown) => new Server(label), {}, { label: 'a', id: 'i-1' }],
    ['an instance, after a report of a null', (label: unknown) => new Server(label), { id: null }, { label: 'a', id: 'i-1' }],
    ['a plain object with an id Clay cannot hold', (label: unknown) => ({ label, id: 10n }), { id: 'i-2', label: 'b' }, { label: 'a', id: 'i-2' }],
  ])('is kept as a create answers with %s, and as it reported where that says nothing', async (_, answer, object, attributes) => {
    expect(await apply(new ServerProvider(answer, { object }))).toHaveLength(1);

    expect(await kept()).toEqual([{ attributes, tainted: true }]);
  });

  it('leaves out what a create reported and then answers without', async () => {
    await apply(new ServerProvider((label) => ({ label }), { object: { label: 'a', id: 'i-1' } }));

    const [{ attributes }] = await kept();
    expect(attributes).toEqual({ label: 'a' });
  });

  it.each([
    ['nothing at all', {}, ''],
    ['only what is null', { id: null }, ''],
    ['no plain object', new Map(), '\nserver reported it made an object that is not a plain one, which is a bug in the provider'],
  ])('is said to be lost where a create reports %s and then fails, with why it failed', async (_, object, problem) => {
    expect(await apply(new ServerProvider(refuse, { object }))).toEqual([`no luck${problem}${MAY_HAVE_MADE}`]);

    expect(await kept()).toEqual([]);
  });

  it('is said to be lost where neither a report nor the answer says anything of it', async () => {
    expect(await apply(new ServerProvider(() => null, { object: new Map() }))).toEqual([
      `server returned no object, which is a bug in the provider\nserver reported it made an object that is not a plain one, which is a bug in the provider${MAY_HAVE_MADE}`,
    ]);
  });

  it.each([
    ['nothing', null, 'server returned no object'],
    ['a list', ['i-1'], 'server returned no object'],
    ['an object with nothing the schema names', new Map([['id', 'i-1']]), 'server returned an object that is not a plain one'],
    ['an object with only what is null or a function', Object.create({ id: null, label: () => 'a' }), 'server returned an object that is not a plain one'],
  ])('is said to be lost where a create answers with %s', async (_, given, problem) => {
    expect(await apply(new ServerProvider(() => given))).toEqual([`${problem}, which is a bug in the provider${MAY_HAVE_MADE}`]);

    expect(await kept()).toEqual([]);
  });

  it('is kept without a part whose reading throws', async () => {
    expect(await apply(new ServerProvider((label) => Object.create(throwing('id', { label }))))).toEqual([NOT_PLAIN]);

    expect(await kept()).toEqual([{ attributes: { label: 'a' }, tainted: true }]);
  });

  it('is not said to be lost where a create fails and reported nothing', async () => {
    expect(await apply(new ServerProvider(refuse))).toEqual(['no luck']);
  });

  it('stops the run at an update, and the state holds what it gives and the rest as it was', async () => {
    expect(await apply(new ServerProvider((label) => ({ label, id: 'i-1' })))).toEqual([]);

    expect(await apply(new ServerProvider((label) => Object.create({ label })), 'b')).toEqual([NOT_PLAIN]);
    expect(await kept()).toEqual([{ attributes: { label: 'b', id: 'i-1' }, tainted: undefined }]);
  });

  it('leaves the state as it was where an update answers with nothing the schema names', async () => {
    expect(await apply(new ServerProvider((label) => ({ label, id: 'i-1' })))).toEqual([]);

    expect(await apply(new ServerProvider(() => new Map()), 'b')).toEqual([NOT_PLAIN]);
    expect(await kept()).toEqual([{ attributes: { label: 'a', id: 'i-1' }, tainted: undefined }]);
  });
});
