import { didYouMean } from '@clay/core';
import { Graph } from '@clay/graph';

import { Reference } from '../expressions/references/ReferenceScanner';
import { callKey, NodeKey } from '../keys';
import { GraphNode } from './nodes';

export type Named = Exclude<Reference, { kind: 'count' | 'each' | 'self' }>;

/** The key of the node a reference names, and the part of it the reference spells after its scope. */
interface Sought {
  key: NodeKey;
  name: string;
}

/** A module with no such call names the call; a module output, the output. */
function sought(reference: Named, moduleScopes: Set<string>): Sought {
  if (reference.kind === 'resource' || reference.kind === 'data') return { key: reference.key, name: `${reference.reference.type}.${reference.reference.name}` };
  if (reference.kind !== 'output') return { key: reference.key, name: reference.name };
  if (!moduleScopes.has(reference.scope)) return { key: callKey(reference.call.withoutKeys()), name: reference.module };

  return { key: reference.key, name: reference.name ?? '' };
}

function nameOf(node: GraphNode): string {
  if (node.kind === 'resource') return `${node.block.resourceType}.${node.block.name}`;
  if (node.kind === 'data') return `${node.block.dataSourceType}.${node.block.name}`;
  if (node.kind === 'module') return node.block.name;

  return node.name;
}

/** The names of the nodes whose key is its scope followed by their own name; a key spells its kind, so they are of its kind and scope. */
function* namesBeside({ key, name }: Sought, graph: Graph<GraphNode, NodeKey>): Generator<string> {
  const scope = key.slice(0, key.length - name.length);
  for (const [other, node] of graph.entries()) {
    const named = nameOf(node);
    if (other === scope + named) yield named;
  }
}

function suggested(reference: Named, moduleScopes: Set<string>, graph: Graph<GraphNode, NodeKey>): string {
  const wanted = sought(reference, moduleScopes);

  return didYouMean(wanted.name, namesBeside(wanted, graph), (name) => (reference.kind === 'data' ? `data.${name}` : name));
}

function described(reference: Named, moduleScopes: Set<string>): string {
  if (reference.kind === 'variable') return `variable "${reference.name}" is not defined`;
  if (reference.kind === 'local') return `local "${reference.name}" is not defined`;
  if (reference.kind === 'resource') return `"${reference.key}" is not declared in the configuration`;
  // As written: the error's place names the module.
  if (reference.kind === 'data') return `"${reference.name}" is not declared in the configuration`;

  return moduleScopes.has(reference.scope) ? `module "${reference.module}" has no output "${reference.name}"` : `module "${reference.module}" is not declared`;
}

/** What is missing, and the declared name of its kind it may mean. */
export function describeMissing(reference: Named, moduleScopes: Set<string>, graph: Graph<GraphNode, NodeKey>): string {
  return described(reference, moduleScopes) + suggested(reference, moduleScopes, graph);
}
