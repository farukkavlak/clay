import { ExactNumber, isUnknown, kit, planFromSchema, PlannedChange, PlanRequest, Provider, Schema, types } from '@clay/provider';
import { localProvider } from '@clay/provider-local';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { errorOf, orchestratorIn, placeOf } from '../helpers';

const UNREADABLE = 's3cret-label';

const THING: Schema = { label: { type: types.string, required: true }, size: { type: types.number } };

/** Notes what each import is given, refuses the label "bad", and quotes the configuration where it finds nothing by an id or cannot read it. */
class Recorder implements Provider {
  readonly name = 'rec';
  readonly resources = ['rec_thing'];
  readonly dataSources = [];
  readonly importable = ['rec_thing'];
  readonly imports: { id: string; config: Record<string, unknown> }[] = [];

  async getSchema(): Promise<Schema> {
    return THING;
  }

  async validate(_type: string, { label }: Record<string, unknown>): Promise<void> {
    if (label === 'bad') throw new Error('rec_thing refuses the label "bad"');
  }

  async plan(_type: string, request: PlanRequest): Promise<PlannedChange> {
    return planFromSchema(THING, request);
  }

  async read(_type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    if (prior.label === UNREADABLE) throw new Error(`cannot read ${UNREADABLE}`);
    return prior;
  }

  async create(_type: string, { planned }: { planned: Record<string, unknown> }): Promise<Record<string, unknown>> {
    return planned;
  }

  async update(_type: string, { planned }: { planned: Record<string, unknown> }): Promise<Record<string, unknown>> {
    return planned;
  }

  async delete(): Promise<void> {}

  async getDataSourceSchema(): Promise<Schema> {
    return {};
  }

  async validateDataSource(): Promise<void> {}

  async readDataSource(): Promise<Record<string, unknown>> {
    return {};
  }

  async importResource(_type: string, id: string, config: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    this.imports.push({ id, config });
    if (id === 'lost') throw new Error(`nothing in ${String(config.label)}`);
    return { label: id === 'unreadable' ? config.label : id };
  }
}

const importedBy = (id: string) => `import {\n to = rec_thing.a\n id = "${id}"\n}\n`;

const imported = importedBy('x');

describe('an import block, as the provider sees it', () => {
  let dir: string;
  let recorder: Recorder;

  const plan = (config: string) => orchestratorIn(dir, recorder, localProvider(kit, { root: dir })).plan(config);

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'clay-import-config-')));
    recorder = new Recorder();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('gives the provider what the block sets, as the schema reads it', async () => {
    await plan(`resource "rec_thing" "a" {\n label = "x"\n size = 3\n}\n${imported}`);

    expect(recorder.imports).toEqual([{ id: 'x', config: { label: 'x', size: ExactNumber.parse('3') } }]);
  });

  it('gives a value only the apply knows as unknown', async () => {
    await plan(`resource "random_string" "r" {\n length = 4\n}\nresource "rec_thing" "a" {\n label = random_string.r.result\n}\n${imported}`);

    expect(recorder.imports.map(({ config }) => isUnknown(config.label))).toEqual([true]);
  });

  // The check before the plan cannot read the file, so only the plan sees the label.
  it('refuses what the provider refuses before it asks for the import', async () => {
    await fs.writeFile(path.join(dir, 'label.txt'), 'bad', 'utf8');
    const config = `data "local_file" "l" {\n path = "label.txt"\n}\nresource "rec_thing" "a" {\n label = data.local_file.l.content\n}\n${imported}`;

    const error = await errorOf(() => plan(config));

    expect([error.message, error.position.line]).toEqual(['rec_thing refuses the label "bad"', placeOf(config, 'resource "rec_thing"').line]);

    expect(recorder.imports).toEqual([]);
  });

  describe('of a block with a sensitive value', () => {
    const secret = `variable "s" {\n type = string\n sensitive = true\n default = "${UNREADABLE}"\n}\n`;
    const ignoring = `resource "rec_thing" "a" {\n label = var.s\n size = 3\n lifecycle {\n  ignore_changes = [label, size]\n }\n}\n`;

    it.each([
      ['the import', 'lost', 'rec_thing failed to import; a value given to it is sensitive, so the reason is not shown'],
      ['the read after it', 'unreadable', 'rec_thing.a: rec_thing failed to read; a value given to it is sensitive, so the reason is not shown'],
    ])('hides why %s failed', async (_call, id, message) => {
      const error = await errorOf(() => plan(`${secret}resource "rec_thing" "a" {\n label = var.s\n}\n${importedBy(id)}`));

      expect(error.message).toBe(message);
    });

    it('keeps what was imported sensitive where its changes are ignored', async () => {
      const error = await errorOf(() => plan(`${secret}${ignoring}output "o" {\n value = rec_thing.a.label\n}\n${imported}`));

      expect(error.message).toBe('output "o" holds a sensitive value; write sensitive = true to export it');
    });

    it('marks no ignored value the object does not hold, so the import plans no change', async () => {
      const config = ignoring.replace('size = 3', 'size = var.n').replace('label = var.s', 'label = "x"');
      const { actions } = await plan(`variable "n" {\n type = number\n sensitive = true\n default = 3\n}\n${config}${imported}`);

      expect(actions).toEqual([expect.objectContaining({ type: 'NO_OP', importedFrom: 'x' })]);
      expect(actions[0]).not.toHaveProperty('marksChange');
    });
  });
});
