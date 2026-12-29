import { Address, DataAddress, dependenciesCovering, DeposedObject, ExpectedError, State } from '@clay/core';
import { Graph } from '@clay/graph';
import { ResourceBlock, spell } from '@clay/parser';
import { PlanAction } from '@clay/planner';

import { GraphNode, resourceDependencies, spellNode } from '../graph/nodes';
import { ConfiguredResource } from './DesiredStateBuilder';
import { append } from '../append';
import { deposedAt, objectAt } from '../held';
import { blockKey, dataBlockKey, NodeKey } from '../keys';
import { withPlace } from '../place';
import { Queue } from '../Queue';

/** An object destroyed apart from its block: a delete, a deposed object, the old object of a create-first replace, or a replace's old object that has to go before its turn. */
export interface DestroyNode {
  kind: 'destroy';
  action: PlanAction;
  /** Where the configuration still holds it, so a failure is shown there. */
  block?: ResourceBlock;
}

/** Between many nodes and many others that wait for them, so n readers of n objects take 2n edges, not n². */
export interface WaitNode {
  kind: 'wait';
}

export type ApplyNode = GraphNode | DestroyNode | WaitNode;

/** What a replace left behind is destroyed apart from the resource it was left by, which may be destroyed too. */
const deposedKey = (address: string) => `${address} (deposed)`;

/** A resource's key has no `:`, so this is apart from every block. */
const destroyKey = (object: string) => `destroy:${object}`;

const waitKey = (dependency: string) => `wait:${dependency}`;

const remakeKey = (block: string) => `remake:${block}`;

/** One object going away, and what it read, by the dependencies in state. */
interface Going {
  action: PlanAction;
  reads: string[];
  /** The block of a replace that makes the new object first, which leaves this one deposed. */
  madeBy?: string;
}

const isPlainReplace = (action: PlanAction) => action.type === 'REPLACE' && !action.createBeforeDestroy;

const readsOf = (objects: DeposedObject[]) => objects.flatMap(({ dependencies = [] }) => dependencies);

/** Its key, and what it read: a replace that makes the new object first leaves the current one deposed beside any left before. */
function goingOf(action: PlanAction, state: State): [string, Going] | undefined {
  const address = Address.of(action);
  const key = address.toString();

  if (action.deposed) return [deposedKey(key), { action, reads: readsOf(deposedAt(address, state)) }];
  if (action.type !== 'REPLACE' && action.type !== 'DELETE') return undefined;

  const current = objectAt(address, state);
  if (action.type === 'DELETE' || !action.createBeforeDestroy) return [key, { action, reads: readsOf([current]) }];

  const left = state.deposed?.[key] ?? [];
  return [deposedKey(key), { action: { type: 'DELETE', deposed: true, ...address.fields() }, reads: readsOf([...left, current]), madeBy: blockKey(address.block()) }];
}

/** By its address, with ` (deposed)` for what replaces left behind, before this run or in it. */
function goingObjects(actions: PlanAction[], state: State): Map<string, Going> {
  const going = new Map<string, Going>();

  for (const action of actions) {
    const entry = goingOf(action, state);
    if (entry && (entry[1].madeBy || !going.has(entry[0]))) going.set(...entry);
  }

  return going;
}

function reaches(stepsFrom: (at: string) => string[], from: string, to: string): boolean {
  const seen = new Set([from]);
  const queue = new Queue([from]);

  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    if (at === to) return true;

    for (const step of stepsFrom(at))
      if (!seen.has(step)) {
        seen.add(step);
        queue.push(step);
      }
  }

  return false;
}

/** The keys of the objects going away, by their block. */
function goingByBlock(going: Map<string, Going>): Map<NodeKey, string[]> {
  const byBlock = new Map<NodeKey, string[]>();
  for (const [key, { action }] of going) {
    const block = blockKey(Address.of(action).block());
    append(byBlock, block, key);
  }

  return byBlock;
}

/** The keys of the objects going away that a dependency covers, each kept under every dependency that does. */
function goingCovered(going: Map<string, Going>): (dependency: string) => string[] {
  const byDependency = new Map<string, string[]>();
  for (const [key, { action }] of going) for (const dependency of dependenciesCovering(Address.of(action))) append(byDependency, dependency.toString(), key);

  return (dependency) => byDependency.get(dependency) ?? [];
}

/** Whether objects of the block `reader` and of the block it read can read each other, by the blocks the objects going away read. */
function loopsAmong(going: Map<string, Going>, byBlock: Map<NodeKey, string[]>): (reader: NodeKey, read: NodeKey) => boolean {
  const blocks = new Graph<null, NodeKey>();
  for (const block of byBlock.keys()) blocks.addNode(block, null);
  for (const { action, reads } of going.values())
    for (const read of reads.map((dependency) => blockKey(Address.parse(dependency).block()))) if (blocks.hasNode(read)) blocks.addEdge(blockKey(Address.of(action).block()), read);

  const components = blocks.components();
  return (reader, read) => components.get(reader) === components.get(read);
}

/** Each object `key` reads, but one that reads `key` already. */
function readEach(next: Map<string, string[]>, key: string, reads: string[]): void {
  for (const read of reads) if (!reaches((at) => next.get(at) ?? [], read, key)) append(next, key, read);
}

/**
 * Each object to the ones it reads, which are destroyed after it: every object a dependency covers, deposed ones too.
 * Objects left at different times can name each other, which no order holds, so a read that would close a loop is dropped.
 * Between blocks that cannot read each other no read closes one, so readers go through the dependency's wait node.
 */
function readsAmong(going: Map<string, Going>): Map<string, string[]> {
  const loops = loopsAmong(going, goingByBlock(going));
  const coveredBy = goingCovered(going);
  const next = new Map<string, string[]>();

  for (const [key, { action, reads }] of going)
    for (const dependency of reads)
      if (loops(blockKey(Address.of(action).block()), blockKey(Address.parse(dependency).block()))) readEach(next, key, coveredBy(dependency));
      else {
        if (!next.has(waitKey(dependency))) next.set(waitKey(dependency), coveredBy(dependency));
        append(next, key, waitKey(dependency));
      }

  return next;
}

/** What reads a replace that destroys its object before making the new one, or reads what does, and the wait nodes between. Each has to be destroyed before that replace. */
function beforeReplaces(going: Map<string, Going>, next: Map<string, string[]>): Set<string> {
  const readBy = new Map<string, string[]>();
  for (const [key, reads] of next) for (const read of reads) append(readBy, read, key);

  const found = new Set<string>();
  const queue = new Queue([...going].filter(([, { action }]) => isPlainReplace(action)).map(([key]) => key));

  for (let at = queue.shift(); at !== undefined; at = queue.shift())
    for (const reader of readBy.get(at) ?? [])
      if (!found.has(reader)) {
        found.add(reader);
        queue.push(reader);
      }

  return found;
}

/** By the dependency, the blocks of what reads through it. */
type Readers = Map<string, Set<NodeKey>>;

/**
 * The blocks of what stays and reads, by the plan or by state.
 * A new object reads what is there when it is made, and a replace's old object is ordered among the objects going away.
 */
function readersOfBlocks(actions: PlanAction[], state: State): Readers {
  const readers: Readers = new Map();

  for (const action of actions) {
    if (action.type !== 'UPDATE' && action.type !== 'NO_OP') continue;

    const address = Address.of(action);
    for (const dependency of [...(action.dependencies ?? []), ...readsOf([objectAt(address, state)])])
      readers.set(dependency, (readers.get(dependency) ?? new Set()).add(blockKey(address.block())));
  }

  return readers;
}

/** The blocks of what stays and reads the object at `address`. */
function readersOf(readers: Readers, address: Address): NodeKey[] {
  return [...new Set(dependenciesCovering(address).flatMap((dependency) => [...(readers.get(dependency.toString()) ?? [])]))];
}

function blockOf(graph: Graph<ApplyNode>, action: PlanAction): ResourceBlock | undefined {
  const key = blockKey(Address.of(action).block());
  const node = graph.hasNode(key) ? graph.getNode(key) : undefined;

  return node?.kind === 'resource' ? node.block : undefined;
}

function addDestroy(graph: Graph<ApplyNode>, key: string, { action, madeBy }: Going, providers: string[]): void {
  graph.addNode(destroyKey(key), { kind: 'destroy', action, block: blockOf(graph, action) });
  for (const provider of providers) graph.addEdge(provider, destroyKey(key));
  if (isPlainReplace(action)) graph.addEdge(destroyKey(key), blockKey(Address.of(action).block()));
  if (madeBy) graph.addEdge(madeBy, destroyKey(key));
}

/** Each instance of the type's provider, since a move may have taken the object from the address it is destroyed at. */
function providersOf(config: Graph<GraphNode, NodeKey>): (going: Going) => string[] {
  const byType = new Map<string, string[]>();
  for (const [key, node] of config.entries()) if (node.kind === 'provider') for (const type of node.resources) append(byType, type, key);

  return (going) => byType.get(going.action.resourceType) ?? [];
}

/** `from` and every node it reaches by `stepsFrom`. */
function reachedFrom(stepsFrom: (at: string) => string[], from: string): Set<string> {
  const seen = new Set([from]);
  const stack = [from];

  for (let at = stack.pop(); at !== undefined; at = stack.pop())
    for (const step of stepsFrom(at))
      if (!seen.has(step)) {
        seen.add(step);
        stack.push(step);
      }

  return seen;
}

/** A reader that stays, and the node that destroys the object it reads. The node waits for the reader. */
interface Wait {
  reader: string;
  node: string;
  /** Set for the old object of a create-first replace, which always waits. */
  madeBy?: string;
}

function waitsOf(going: Map<string, Going>, nodeOf: (key: string) => string, readers: Readers): Wait[] {
  return [...going].flatMap(([key, { action, madeBy }]) => readersOf(readers, Address.of(action)).map((reader) => ({ reader, node: nodeOf(key), madeBy })));
}

/** By a node, the ones at the other end of its edges. */
type Edges = Map<string, string[]>;

/**
 * Each edge but one that would close a loop. An edge from a node that does not reach the node it goes to opens no way back,
 * so what a node reaches is found once for all its edges.
 */
function addOpen(graph: Graph<ApplyNode>, edges: Edges): void {
  for (const [from, tos] of edges) {
    const reaching = reachedFrom((at) => graph.dependenciesOf(at), from);
    for (const to of tos) if (!reaching.has(to)) graph.addEdge(from, to);
  }
}

/** By the data source read at apply, the nodes that destroy objects of the blocks it reads: it waits for each, so it sees what the apply leaves. */
function readsAfter(config: Graph<GraphNode, NodeKey>, going: Map<string, Going>, nodeOf: (key: string) => string, readAtApply: readonly string[]): Edges {
  const byBlock = goingByBlock(going);
  const dataBlocks = new Set(readAtApply.map((address) => dataBlockKey(DataAddress.parse(address).block())));

  const edges: Edges = new Map();
  for (const data of dataBlocks) for (const block of resourceDependencies(config, data)) for (const key of byBlock.get(blockKey(block)) ?? []) append(edges, data, nodeOf(key));

  return edges;
}

/**
 * Each read but one that would close a loop, as its node waits for the data source already. The reads of a data source change nothing that
 * waits for it, so what does is found once for all of them.
 */
function addReads(graph: Graph<ApplyNode>, reads: Edges): void {
  for (const [data, nodes] of reads) {
    const waiting = reachedFrom((at) => graph.dependentsOf(at), data);
    for (const node of nodes) if (!waiting.has(node)) graph.addEdge(node, data);
  }
}

/**
 * What stays and reads an object is updated before the node that destroys it, and a data source read at apply reads after it.
 * The old object of a create-first replace waits first, always, so what stays moves to the new object before the old one goes.
 * Then the reads, then the other waits, each dropped where it would close a loop. A read is dropped where the old object of a
 * create-first replace already waits for what stays and reads the data source; a wait is dropped where what stays reads the
 * replace the object goes before.
 */
function addWaits(graph: Graph<ApplyNode>, waits: Wait[], reads: Edges): void {
  for (const { reader, node } of waits.filter(({ madeBy }) => madeBy)) graph.addEdge(reader, node);
  addReads(graph, reads);

  const byReader: Edges = new Map();
  for (const { reader, node } of waits.filter(({ madeBy }) => !madeBy)) append(byReader, reader, node);
  addOpen(graph, byReader);
}

/** The blocks whose old objects plain replaces destroy ahead of them, each with those objects' nodes. */
function destroyedAhead(going: Map<string, Going>, first: Set<string>): Map<string, string[]> {
  const ahead = new Map([...going].filter(([key, { action }]) => isPlainReplace(action) && first.has(key)));
  return new Map([...goingByBlock(ahead)].map(([block, keys]) => [block, keys.map((key) => destroyKey(key))]));
}

/** The graph, where each object destroyed ahead of its block waits for all its block waits for. Objects that need each other's blocks make loops. */
function withRemakes(graph: Graph<ApplyNode>, ahead: Map<string, string[]>): Graph<null> {
  const wanted = new Graph<null>();
  for (const [key] of graph.entries()) wanted.addNode(key, null);
  for (const [key] of graph.entries()) for (const dependent of graph.dependentsOf(key)) wanted.addEdge(key, dependent);

  for (const [block, nodes] of ahead) {
    const remake = remakeKey(block);
    wanted.addNode(remake, null);
    for (const dependency of graph.dependenciesOf(block)) wanted.addEdge(dependency, remake);
    for (const node of nodes) wanted.addEdge(remake, node);
  }

  return wanted;
}

/**
 * No old object is destroyed ahead of its block until all that making the new one waits for is done, so a failure there costs no object.
 * Replaces that need each other are one group: what any of them waits for outside the group comes before every destroy in it.
 */
function addRemakeWaits(graph: Graph<ApplyNode>, ahead: Map<string, string[]>): void {
  if (ahead.size === 0) return;

  const wanted = withRemakes(graph, ahead);
  const groups = wanted.components();
  const gates = new Map<string, string>();
  for (const [block, nodes] of ahead) {
    const group = groups.get(remakeKey(block))!;
    const gate = gates.get(group) ?? remakeKey(block);
    if (!gates.has(group)) graph.addNode(gate, { kind: 'wait' });
    gates.set(group, gate);
    for (const node of nodes) graph.addEdge(gate, node);
  }

  for (const [key, group] of groups) {
    const gate = gates.get(group);
    if (gate === undefined) continue;

    for (const dependency of wanted.dependenciesOf(key)) if (groups.get(dependency) !== group) graph.addEdge(dependency, gate);
  }
}

function spellApply(node: GraphNode | DestroyNode): string {
  if (node.kind !== 'destroy') return spellNode(node);

  const address = Address.of(node.action).toString();
  return node.action.deposed ? `destroying the old ${address}` : `destroying ${address}`;
}

/** Every loop runs through the old object of a create-first replace, so its block is where to break it. */
export class NoApplyOrder extends ExpectedError {
  constructor(
    message: string,
    readonly createFirst: Address
  ) {
    super(message);
    this.name = 'NoApplyOrder';
  }
}

/** Each step waits for the next. A wait node runs nothing, so it is no step; every loop holds an object or a block. */
function refuseLoop(graph: Graph<ApplyNode>, going: Map<string, Going>): void {
  const loop = graph.findCycle();
  if (!loop) return;

  const steps = loop.slice(0, -1).flatMap((key) => {
    const node = graph.getNode(key);
    return node.kind === 'wait' ? [] : [spellApply(node)];
  });
  const message = `No order applies this plan: ${steps[0]} waits for ${[...steps.slice(1), steps[0]].join(', which waits for ')}`;
  const createFirst = [...going].find(([key, { madeBy }]) => madeBy && loop.includes(destroyKey(key)));
  if (!createFirst) throw new ExpectedError(message);

  throw new NoApplyOrder(message, Address.of(createFirst[1].action));
}

/**
 * The configuration's graph, with a node for each object destroyed apart from its block.
 * A replace whose object reads nothing it has to go before is destroyed by its block, after what the block reads, so the new values are checked before the old object goes.
 * One destroyed ahead of its block waits for all its block waits for, but the replaces that need each other.
 * Every object going away waits for what stays and reads it to be updated, so nothing outlives what it reads, unless what stays needs the replace made first.
 * The old object of a replace that makes the new one first always waits for what stays and reads it. A loop there is refused before anything runs.
 * A data source `readAtApply` names reads after the objects going away of the blocks it reads, except where that would close a loop.
 */
export function applyGraph(config: Graph<GraphNode, NodeKey>, actions: PlanAction[], state: State, readAtApply: readonly string[]): Graph<ApplyNode> {
  const graph = new Graph<ApplyNode>();
  for (const [key, node] of config.entries()) graph.addNode(key, node);
  for (const [key] of config.entries()) for (const dependent of config.dependentsOf(key)) graph.addEdge(key, dependent);

  const going = goingObjects(actions, state);
  const next = readsAmong(going);
  const first = beforeReplaces(going, next);
  const byBlock = (key: string) => isPlainReplace(going.get(key)!.action) && !first.has(key);
  // A key in `next` that is no object going away is a wait node.
  const isWait = (key: string) => !going.has(key);
  const nodeOf = (key: string) => {
    if (isWait(key)) return key;

    return byBlock(key) ? blockKey(Address.of(going.get(key)!.action).block()) : destroyKey(key);
  };

  const providers = providersOf(config);
  for (const [key, object] of going) if (!byBlock(key)) addDestroy(graph, key, object, providers(object));
  for (const key of next.keys()) if (isWait(key)) graph.addNode(key, { kind: 'wait' });
  for (const [key, reads] of next) for (const read of reads) graph.addEdge(nodeOf(key), nodeOf(read));
  addWaits(graph, waitsOf(going, nodeOf, readersOfBlocks(actions, state)), readsAfter(config, going, nodeOf, readAtApply));
  addRemakeWaits(graph, destroyedAhead(going, first));
  refuseLoop(graph, going);

  return graph;
}

/** Run at plan too, so a loop is refused before the plan is approved, at the block to change. */
export function checkApplyOrder(config: Graph<GraphNode, NodeKey>, actions: PlanAction[], state: State, desired: ConfiguredResource[], readAtApply: readonly string[]): void {
  try {
    applyGraph(config, actions, state, readAtApply);
  } catch (error) {
    if (!(error instanceof NoApplyOrder)) throw error;

    // A create-first replace is planned from its block, so the block is there.
    const found = desired.find((resource) => resource.address.toString() === error.createFirst.toString());
    if (found === undefined) throw new Error(`no block plans ${error.createFirst}, a create-first replace, which is a bug`, { cause: error });

    throw withPlace(error, found.block.position, spell(found.block), found.address.module);
  }
}
