import { CreateRequest, PlannedChange, planFromSchema, PlanRequest, Provider, Schema, types } from '@clay/provider';
import { State } from '@clay/core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn, TestEngine } from '../helpers';
import { start } from '../start';

const SCHEMA: Schema = {
  tags: { type: types.map(types.string), optional: true },
  made: { type: types.string, computed: true, sensitiveWith: ['tags'] },
};

/** Holds one box, whose tags a test changes outside Clay. */
class Boxes implements Provider {
  readonly name = 'boxes';
  readonly resources = ['box'];
  readonly dataSources = [];
  live: Record<string, unknown> = {};

  async getSchema(): Promise<Schema> {
    return SCHEMA;
  }

  async getDataSourceSchema(): Promise<Schema> {
    return {};
  }

  async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    return planFromSchema(SCHEMA, request);
  }

  async validate(): Promise<void> {}

  async validateDataSource(): Promise<void> {}

  async read(): Promise<Record<string, unknown>> {
    return this.live;
  }

  async create(_type: string, { config }: CreateRequest): Promise<Record<string, unknown>> {
    this.live = { ...config, made: `from ${JSON.stringify(config.tags)}` };
    return this.live;
  }

  async update(): Promise<Record<string, unknown>> {
    throw new Error('nothing changes in place');
  }

  async delete(): Promise<void> {}

  async readDataSource(): Promise<Record<string, unknown>> {
    return {};
  }
}

const BOX = `variable "token" {
  default   = "s3cret"
  sensitive = true
}
resource "box" "a" {
  tags = { token = var.token, other = "o" }
  lifecycle {
    ignore_changes = [tags]
  }
}
`;

describe('a sensitive part of an ignored value that is gone outside Clay', () => {
  let dir: string;
  let boxes: Boxes;
  let engine: TestEngine;

  const outputs = async () => (JSON.parse(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')) as State).outputs;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-lost-part-'));
    boxes = new Boxes();
    engine = orchestratorIn(dir, boxes);
    for await (const _ of start(engine, BOX));
    boxes.live = { ...boxes.live, tags: { other: 'o' } };
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('leaves a value worked out from the rest known, and not sensitive', async () => {
    const config = `${BOX}output "none" { value = box.a.tags == {} }\noutput "tags" { value = box.a.tags }\n`;

    for await (const _ of start(engine, config));

    expect(await outputs()).toMatchObject({ none: { value: false }, tags: { value: { other: 'o' } } });
  });

  it('is still sensitive once it is back', async () => {
    for await (const _ of start(engine, BOX));
    boxes.live = { ...boxes.live, tags: { other: 'o', token: 's3cret' } };

    await expect(engine.plan(`${BOX}output "tags" { value = box.a.tags }\n`)).rejects.toThrow('output "tags" holds a sensitive value');
  });

  it('leaves what the provider made from it sensitive', async () => {
    for await (const _ of start(engine, BOX));

    await expect(engine.plan(`${BOX}output "made" { value = box.a.made }\n`)).rejects.toThrow('output "made" holds a sensitive value');
  });
});
