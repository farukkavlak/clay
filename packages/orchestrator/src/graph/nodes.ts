import { BlockAddress, DataBlockAddress, Module } from '@clay/core';
import { Graph } from '@clay/graph';
import { AttributeValue, DataBlock, ModuleBlock, Position, ProviderBlock, ReferenceNode, ResourceBlock, spellProvider } from '@clay/parser';

import { NodeKey, WrittenCall } from '../keys';
import { Queue } from '../Queue';
import { Declared } from '../values/declared';

/** The module as written, not an instance; a node runs once per instance. A module call sits in its caller. */
interface InModule {
  module: Module;
}

/** `context` is where the value is read, not where it is declared: a module input is read in the call. */
export interface ValueNode extends InModule {
  name: string;
  value: AttributeValue | undefined;
  context: Module | WrittenCall;
  position: Position;
  declaration: string;
}

/** An output always has a value; a variable may not until a call gives it one. */
export type OutputNode = ValueNode & { value: AttributeValue; declared: Declared; dependsOn?: ReferenceNode[] };

export type LocalNode = ValueNode & { value: AttributeValue };

const SPELLED = { variable: 'var', local: 'local', output: 'output' };

export type GraphNode =
  /** `alias` is the provider instance its block takes, left out for the default one. */
  | ({ kind: 'resource'; block: ResourceBlock; alias?: string } & InModule)
  | ({ kind: 'variable' } & ValueNode)
  | ({ kind: 'local' } & LocalNode)
  | ({ kind: 'output' } & OutputNode)
  | ({ kind: 'module'; block: ModuleBlock } & InModule)
  /** `alias` as on a resource. */
  | ({ kind: 'data'; block: DataBlock; alias?: string } & InModule)
  /** The resource types it makes, so an object of one is destroyed after it is configured; `block` where the configuration sets it. */
  | ({ kind: 'provider'; name: string; alias?: string; resources: readonly string[]; block?: ProviderBlock } & InModule);

export type ResourceNode = Extract<GraphNode, { kind: 'resource' }>;
export type DataNode = Extract<GraphNode, { kind: 'data' }>;
export type ModuleNode = Extract<GraphNode, { kind: 'module' }>;

export function blockAddress({ module, block }: ResourceNode): BlockAddress {
  return new BlockAddress(module, block.resourceType, block.name);
}

/** `module.m.var.x`. */
export function spellNode(node: GraphNode): string {
  if (node.kind === 'resource') return blockAddress(node).toString();
  if (node.kind === 'module') return node.module.child(node.block.name).toString();
  if (node.kind === 'data') return new DataBlockAddress(node.module, node.block.dataSourceType, node.block.name).toString();
  if (node.kind === 'provider') return spellProvider(node.name, node.alias);

  return node.module.qualify(`${SPELLED[node.kind]}.${node.name}`);
}

/** The resource blocks `key` reads, looking through the variables, locals, outputs and data sources in between. */
export function resourceDependencies(graph: Graph<GraphNode, NodeKey>, key: NodeKey): BlockAddress[] {
  const found = new Map<NodeKey, ResourceNode>();
  const seen = new Set([key]);
  const queue = new Queue([key]);

  for (let next = queue.shift(); next !== undefined; next = queue.shift())
    for (const dependency of graph.dependenciesOf(next)) {
      if (seen.has(dependency)) continue;
      seen.add(dependency);

      const node = graph.getNode(dependency);
      if (node.kind === 'resource') found.set(dependency, node);
      else queue.push(dependency);
    }

  return [...found].sort(([one], [other]) => (one < other ? -1 : 1)).map(([, node]) => blockAddress(node));
}
