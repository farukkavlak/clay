import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, installPackage, refusalIn } from '../helpers';

/** A provider whose calls each take a while and write down, in `calls`, how many of their kind run beside them. */
const COUNTING = `
const { appendFileSync } = require('node:fs');
const running = { plan: 0, create: 0, delete: 0 };
const counted = async (kind) => {
  running[kind] += 1;
  appendFileSync('calls', kind + ' ' + running[kind] + '\\n');
  await new Promise((resolve) => setTimeout(resolve, 50));
  running[kind] -= 1;
};
module.exports = (kit) => {
  const schema = { size: { type: kit.types.number, required: true }, id: { type: kit.types.string, computed: true, kept: true } };
  return {
    name: 'cloud',
    resources: ['cloud_disk'],
    dataSources: [],
    getSchema: async () => schema,
    validate: async () => {},
    plan: async (type, request) => { await counted('plan'); return kit.planFromSchema(schema, request); },
    read: async (type, prior) => prior,
    getDataSourceSchema: async () => ({}),
    validateDataSource: async () => {},
    readDataSource: async () => ({}),
    create: async (type, { config }) => { await counted('create'); return { ...config, id: 'disk' }; },
    update: async (type, { prior, config }) => ({ ...prior, ...config }),
    delete: async () => { await counted('delete'); },
  };
};`;

/** More than the engine runs at once on its own. */
const CONFIG = 'clay {\n  providers = { cloud = "clay-cloud" }\n}\nresource "cloud_disk" "a" {\n  count = 12\n  size  = 5\n}\n';

describe('--parallelism', () => {
  let dir: string;

  /** The most calls of each kind `command` ran at once. */
  const mostIn = async (...command: string[]): Promise<Record<string, number>> => {
    await fs.rm(path.join(dir, 'calls'), { force: true });
    await clayOutput(dir, ...command);

    const calls = await fs.readFile(path.join(dir, 'calls'), 'utf8');
    const most: Record<string, number> = {};
    for (const [, kind, running] of calls.matchAll(/^(\w+) (\d+)$/gm)) most[kind] = Math.max(most[kind] ?? 0, Number(running));
    return most;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-parallelism-'));
    await fs.writeFile(path.join(dir, 'main.clay'), CONFIG, 'utf8');
    await installPackage(dir, 'clay-cloud', COUNTING);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is how many a plan plans at once', async () => {
    expect(await mostIn('plan', '--parallelism', '4')).toEqual({ plan: 4 });
  });

  it('is how many an apply plans at once, and how many it makes', async () => {
    expect(await mostIn('apply', '-y', '--parallelism', '3')).toMatchObject({ plan: 3, create: 3 });
  });

  it('is 10 when none is given', async () => {
    expect(await mostIn('apply', '-y')).toMatchObject({ plan: 10, create: 10 });
  });

  it('is how many a destroy destroys at once', async () => {
    await clayOutput(dir, 'apply', '-y');

    expect(await mostIn('destroy', '-y', '--parallelism', '3')).toMatchObject({ delete: 3 });
  });

  it('applies a saved plan with it, since a plan does not hold how many run at once', async () => {
    await clayOutput(dir, 'plan', '--out', 'plan.json', '--parallelism', '4');

    expect(await mostIn('apply', 'plan.json', '--parallelism', '2')).toMatchObject({ create: 2 });
  });

  it.each(['0', '-1', '2.5', 'many', '', '01', '1e3'])('refuses %j', async (value) => {
    expect(await refusalIn(dir, 'apply', '-y', '--parallelism', value)).toContain(
      `option '--parallelism <n>' argument '${value}' is invalid. --parallelism is a whole number from 1`
    );
    expect(existsSync(path.join(dir, 'calls'))).toBe(false);
  });
});
