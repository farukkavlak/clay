import { CreateRequest, kit, planFromSchema, PlannedChange, PlanRequest, Provider, Schema, types } from '@clay/provider';
import { localProvider } from '@clay/provider-local';
import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn } from '../helpers';
import { start } from '../start';

const BODY: Schema = { text: { type: types.string, oneOf: 'body' }, bytes: { type: types.string, oneOf: 'body' } };

/** Takes exactly one of `text` and `bytes`, as a resource and as a data source, and checks nothing itself. */
class ParcelProvider implements Provider {
  readonly name: string = 'parcel_provider';
  readonly resources = ['parcel'];
  readonly dataSources = ['parcel'];

  async getSchema(): Promise<Schema> {
    return { id: { type: types.string, computed: true, kept: true }, ...BODY };
  }

  async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    return planFromSchema(await this.getSchema(), request);
  }

  async validate(): Promise<void> {}

  async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return prior;
  }

  async create(_type: string, { planned }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...planned, id: 'parcel' };
  }

  async update(): Promise<Record<string, unknown>> {
    throw new Error('a parcel is never changed');
  }

  async delete(): Promise<void> {}

  async getDataSourceSchema(): Promise<Schema> {
    return BODY;
  }

  async validateDataSource(): Promise<void> {}

  async readDataSource(_type: string, inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    return inputs;
  }
}

describe('attributes of which exactly one is set', () => {
  let dir: string;

  const newOrchestrator = () => orchestratorIn(dir, localProvider(kit, { root: dir }), new ParcelProvider());

  const apply = async (config: string) => {
    for await (const event of start(newOrchestrator(), config)) if (event.type === 'failed') throw event.error;
  };

  const applied = async () => {
    const { resources } = await new LocalBackend(dir).read();
    return resources['parcel.p'].attributes;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-schema-one-of-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a resource', 'resource "parcel" "p" {}'],
    ['a resource with no instance', 'resource "parcel" "p" {\n  count = 0\n}'],
    ['a data source', 'data "parcel" "p" {}'],
  ])('refuses none for %s, at the block', async (_, config) => {
    await expect(newOrchestrator().plan(config)).rejects.toMatchObject({ message: 'parcel requires "text" or "bytes"', position: { file: 'main.clay', line: 1, column: 1 } });
  });

  it.each([
    ['a resource', 'resource'],
    ['a data source', 'data'],
  ])('refuses both for %s, at the one written second', async (_, kind) => {
    const config = `${kind} "parcel" "p" {\n  bytes = "YQ=="\n  text  = "a"\n}`;

    await expect(newOrchestrator().plan(config)).rejects.toMatchObject({
      message: 'parcel takes only one of "text" and "bytes"',
      position: { file: 'main.clay', line: 3, column: 3 },
    });
  });

  it('says where a null came from', async () => {
    const config = 'variable "t" { default = null }\nresource "parcel" "p" {\n  text = var.t\n}';

    await expect(newOrchestrator().plan(config)).rejects.toMatchObject({
      message: 'parcel requires "text" or "bytes", and var.t, which it reads, is null',
      position: { file: 'main.clay', line: 3 },
    });
  });

  it('takes both written where a condition makes one null', async () => {
    await apply('variable "binary" { default = true }\nresource "parcel" "p" {\n  text  = var.binary ? null : "a"\n  bytes = var.binary ? "YQ==" : null\n}');

    expect(await applied()).toEqual({ id: 'parcel', bytes: 'YQ==' });
  });

  it('takes one known only at apply', async () => {
    await apply('resource "random_string" "r" { length = 4 }\nresource "parcel" "p" {\n  text = random_string.r.result\n}');

    const { resources } = await new LocalBackend(dir).read();
    expect(await applied()).toEqual({ id: 'parcel', text: resources['random_string.r'].attributes.result });
  });
});
