import { Address, DataAddress, Module, ModuleAddress, STATE_VERSION } from '@clay/core';
import { Graph } from '@clay/graph';
import { describe, expect, it } from 'vitest';

import { growth, LINEAR } from '../../../../tests/growth';
import { GraphNode } from '../../src/graph/nodes';
import { blockKey, dataBlockKey, NodeKey } from '../../src/keys';
import { applyGraph } from '../../src/plan/applyGraph';
import { dataBlock, resourceBlock } from '../ast';

const rec = (name: string) => blockKey(new Address(ModuleAddress.root, 'rec', name).block());

/** An object of block `name`, and the block it reads. */
interface Read {
  name: string;
  key?: number;
  reads?: string;
}

/** How long ordering a replace of every object takes, with a data source read at apply that reads the block `dataReads` names. */
function ordered(objects: Read[], dataReads?: string): number {
  const config = new Graph<GraphNode, NodeKey>();
  for (const name of new Set(objects.map((object) => object.name))) config.addNode(rec(name), { kind: 'resource', module: Module.root, block: resourceBlock('rec', name) });
  for (const { name, reads } of objects) if (reads !== undefined) config.addEdge(rec(reads), rec(name));
  const data = new DataAddress(ModuleAddress.root, 'rec', 'd');
  if (dataReads !== undefined) {
    config.addNode(dataBlockKey(data.block()), { kind: 'data', module: Module.root, block: dataBlock('rec', 'd') });
    config.addEdge(rec(dataReads), dataBlockKey(data.block()));
  }

  const actions = objects.map(({ name, key, reads }) => ({ type: 'REPLACE' as const, resourceType: 'rec', name, key, dependencies: reads === undefined ? [] : [`rec.${reads}`] }));
  const resources = Object.fromEntries(
    actions.map((action) => [Address.of(action).toString(), { ...Address.of(action).fields(), attributes: {}, dependencies: action.dependencies }])
  );

  const started = performance.now();
  applyGraph(config, actions, { version: STATE_VERSION, serial: 0, resources }, dataReads === undefined ? [] : [data.toString()]);
  return performance.now() - started;
}

const numbered = (size: number, object: (index: number) => Read) => Array.from({ length: size }, (_, index) => object(index));

/** `size` instances of each of three blocks, each block reading the one before. */
const chained = (size: number): Read[] => [
  ...numbered(size, (key) => ({ name: 'a', key })),
  ...numbered(size, (key) => ({ name: 'b', key, reads: 'a' })),
  ...numbered(size, (key) => ({ name: 'c', key, reads: 'b' })),
];

/** How long ordering a replace of each of `size` instances of one block takes. */
function replaced(size: number): number {
  const config = new Graph<GraphNode, NodeKey>();
  config.addNode(rec('a'), { kind: 'resource', module: Module.root, block: resourceBlock('rec', 'a') });
  const addresses = Array.from({ length: size }, (_, index) => Address.parse(`rec.a[${index}]`));
  const actions = addresses.map((address) => ({ type: 'REPLACE' as const, ...address.fields() }));
  const resources = Object.fromEntries(addresses.map((address) => [address.toString(), { ...address.fields(), attributes: {}, dependencies: [] }]));

  const started = performance.now();
  applyGraph(config, actions, { version: STATE_VERSION, serial: 0, resources }, []);
  return performance.now() - started;
}

/** How long ordering takes where each of `size` instances of a module replaces its own `a`, which its own `b` reads and is planned as `reader`. */
function inModules(size: number, reader: 'REPLACE' | 'NO_OP'): number {
  const config = new Graph<GraphNode, NodeKey>();
  const [a, b] = ['a', 'b'].map((name) => blockKey(Address.parse(`module.m[0].rec.${name}`).block()));
  config.addNode(a, { kind: 'resource', module: Module.root, block: resourceBlock('rec', 'a') });
  config.addNode(b, { kind: 'resource', module: Module.root, block: resourceBlock('rec', 'b') });
  config.addEdge(a, b);

  const actions = Array.from({ length: size }, (_, index) => `module.m[${index}].rec`).flatMap((rec) => [
    { type: 'REPLACE' as const, ...Address.parse(`${rec}.a`).fields(), dependencies: [] },
    { type: reader, ...Address.parse(`${rec}.b`).fields(), dependencies: [`${rec}.a`] },
  ]);
  const resources = Object.fromEntries(
    actions.map((action) => [Address.of(action).toString(), { ...Address.of(action).fields(), attributes: {}, dependencies: action.dependencies }])
  );

  const started = performance.now();
  applyGraph(config, actions, { version: STATE_VERSION, serial: 0, resources }, []);
  return performance.now() - started;
}

describe('applyGraph', () => {
  it.each([
    ['is replaced too', 'REPLACE' as const],
    ['stays', 'NO_OP' as const],
  ])('orders replaces in the instances of a module, where what reads each %s, in time that grows with them', async (_, reader) => {
    expect(await growth(1000, (size) => inModules(size, reader))).toBeLessThan(LINEAR);
  });

  it('orders replaces in time that grows with them', async () => {
    expect(await growth(8000, replaced)).toBeLessThan(LINEAR);
  });

  it('orders replaces a data source reads after, where others read them too, in time that grows with them', async () => {
    expect(await growth(1000, (size) => ordered(chained(size), 'b'))).toBeLessThan(LINEAR);
  });

  it.each([
    ['instances of three blocks, each reading the block before', 2000, chained],
    ['blocks that all read one', 1000, (size: number) => [{ name: 'a' }, ...numbered(size, (index) => ({ name: `b${index}`, reads: 'a' }))]],
    ['blocks that each read the one before', 1000, (size: number) => numbered(size, (index) => ({ name: `b${index}`, reads: index === 0 ? undefined : `b${index - 1}` }))],
  ])('orders replaces of %s in time that grows with them', async (_, size, objects) => {
    expect(await growth(size, (count) => ordered(objects(count)))).toBeLessThan(LINEAR);
  });
});
