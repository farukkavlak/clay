import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn, TestEngine } from '../helpers';
import { Slow } from '../slow';
import { start } from '../start';

const blocks = (...names: string[]) => names.map((name) => `resource "slow" "${name}" {\n  name = "${name}"\n}`).join('\n');

/** Blocks slow.s, `count` of them, and a data source that reads after them. */
const counted = (count: number) => `resource "slow" "s" {\n  count = ${count}\n  name  = "s\${count.index}"\n}\ndata "slow" "d" {\n  name       = "d"\n  depends_on = [slow.s]\n}`;

describe('resources an apply runs together', () => {
  let dir: string;
  let provider: Slow;
  let engine: TestEngine;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-parallel-'));
    provider = new Slow();
    engine = orchestratorIn(dir, provider);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const run = async (config: string): Promise<string[]> => {
    const events: string[] = [];
    for await (const event of start(engine, config)) events.push('action' in event ? `${event.type} ${event.action.name}` : event.type);

    return events;
  };

  const runWith = async (config: string, parallelism: number): Promise<void> => {
    for await (const event of engine.runPlan(await engine.plan(config), config, { parallelism })) if (event.type === 'failed') throw event.error;
  };

  const held = async () => {
    const { resources } = await new LocalBackend(dir).read();
    return Object.keys(resources).sort();
  };

  it('is made together', async () => {
    await run(blocks('a', 'b', 'c', 'd'));

    expect(provider.most).toBe(4);
    expect(await held()).toEqual(['slow.a', 'slow.b', 'slow.c', 'slow.d']);
  });

  it('is made ten at a time', async () => {
    const names = Array.from({ length: 12 }, (_, index) => `r${index}`);

    await run(blocks(...names));

    expect(provider.most).toBe(10);
    expect(await held()).toHaveLength(12);
  });

  describe('with a parallelism given', () => {
    it.each([1, 2, 4])('is made %i at a time', async (parallelism) => {
      await runWith(blocks('a', 'b', 'c', 'd'), parallelism);

      expect(provider.most).toBe(parallelism);
      expect(await held()).toEqual(['slow.a', 'slow.b', 'slow.c', 'slow.d']);
    });

    it('is destroyed as many at a time too', async () => {
      await runWith(blocks('a', 'b', 'c'), 3);
      provider.most = 0;

      await runWith('', 2);

      expect(provider.most).toBe(2);
      expect(await held()).toEqual([]);
    });

    it.each([0, -1, 2.5, Number.NaN])('refuses %s before anything is made', async (parallelism) => {
      await expect(runWith(blocks('a'), parallelism)).rejects.toThrow(`parallelism is a whole number from 1, not ${parallelism}`);

      expect(provider.most).toBe(0);
      expect(await held()).toEqual([]);
    });
  });

  // The `a` resources come first, so the reads of their ids start while the `z` resources are made.
  it('reads at apply within the parallelism, beside what it makes', async () => {
    provider = new Slow(['create', 'readDataSource']);
    engine = orchestratorIn(dir, provider);
    const reads = [0, 1, 2].map((index) => `data "slow" "d${index}" {\n  name = slow.a${index}.id\n}`);
    const config = [blocks('a0', 'a1', 'a2', 'z0', 'z1', 'z2'), ...reads].join('\n');

    await runWith(config, 3);

    expect(provider.most).toBe(3);
    expect(await held()).toEqual(['slow.a0', 'slow.a1', 'slow.a2', 'slow.z0', 'slow.z1', 'slow.z2']);
  });

  it('writes the outputs in the order declared, not the order they resolve', async () => {
    await run(`${blocks('a')}\noutput "late" { value = slow.a.name }\noutput "early" { value = "now" }`);

    const { outputs = {} } = await new LocalBackend(dir).read();
    expect(Object.keys(outputs)).toEqual(['late', 'early']);
  });

  it('waits for the resource it reads', async () => {
    await run(`${blocks('a')}\nresource "slow" "b" {\n  name = "b"\n  note = slow.a.name\n}`);

    expect(provider.most).toBe(1);
    expect(await held()).toEqual(['slow.a', 'slow.b']);
  });

  it('is destroyed together', async () => {
    await run(blocks('a', 'b', 'c'));
    provider.most = 0;

    await run('');

    expect(provider.most).toBe(3);
    expect(await held()).toEqual([]);
  });

  // A delete takes a moment and a read none, so a read not held back would end first.
  it('reads a data source at apply once the objects of what it reads that go are destroyed', async () => {
    await run(counted(3));

    const order: string[] = [];
    for await (const event of start(engine, counted(1))) {
      if (event.type === 'read') order.push(event.address);
      if (event.type === 'applied' && event.action.type === 'DELETE') order.push(`deleted s[${String(event.action.key)}]`);
    }

    expect(order.at(-1)).toBe('data.slow.d');
    expect(order.slice(0, -1).sort()).toEqual(['deleted s[1]', 'deleted s[2]']);
  });

  // `long` is made only once `b` is; a run that waited for `long` would make it a second later.
  it('makes a resource once what it reads is made, not once all beside that is', async () => {
    const events = await run(
      `resource "slow" "long" {\n  name = "long"\n  mode = "create after b"\n}\n${blocks('a')}\nresource "slow" "b" {\n  name = "b"\n  note = slow.a.name\n}`
    );

    expect(events.filter((event) => event.startsWith('applied'))).toEqual(['applied a', 'applied b', 'applied long']);
  });

  describe('when one fails', () => {
    // The failing one comes first, so a run one at a time would stop before it made the others.
    const config = `resource "slow" "aa" {\n  name = "aa"\n  mode = "create fails"\n}\n${blocks('x', 'y')}\nresource "slow" "after" {\n  name = "after"\n  note = slow.x.name\n}\nresource "slow" "reader" {\n  name = "reader"\n  note = slow.aa.name\n}`;

    it('makes all that does not read it, starts nothing that does, and reports the failure last', async () => {
      const events = await run(config);

      expect(events.at(-1)).toBe('failed aa');
      expect(events).toContain('applied x');
      expect(events).toContain('applied y');
      expect(events).toContain('applied after');
      expect(events).not.toContain('started reader');
      expect(await held()).toEqual(['slow.after', 'slow.x', 'slow.y']);
    });
  });
});
