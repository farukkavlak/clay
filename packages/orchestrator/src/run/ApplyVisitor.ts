import { Address, Module, ModuleAddress, Output, SENSITIVE, State } from '@clay/core';
import { ResourceBlock, spell } from '@clay/parser';
import { offPlan, PlanAction } from '@clay/planner';

import { append } from '../append';
import { blockAddress, DataNode, GraphNode, OutputNode } from '../graph/nodes';
import { Instances } from '../instances/Instances';
import { ModuleInstances } from '../instances/ModuleInstances';
import { blockKey, NodeKey, resourceBlockIn } from '../keys';
import { placeOf } from '../place';
import { DataSourceReader } from '../plan/DataSourceReader';
import { shown } from '../shown';
import { typeFits } from '../values/typeFits';
import { outputOf, Value } from '../values/Value';
import { RunEvent } from './RunEvent';
import { ProviderInstances } from '../providers/ProviderInstances';
import { BlockReader } from '../walk/BlockReader';
import { Approved, Checked, PlannedOutput, PlanMismatch, undeclared } from './savedPlanChecks';

/** What a run applies each block with. */
export interface Applying extends Checked {
  read: Omit<Approved, 'actions' | 'outputs'>;
  byBlock: Map<NodeKey, PlanAction[]>;
  /** The root outputs' names, in the order the configuration gives them. */
  declared: string[];
  /** Each root output as state will hold it, set as it resolves. */
  resolved: Map<string, Output>;
}

/** Keeps the plan's order within each group. */
export function groupBy<K extends string>(actions: PlanAction[], key: (address: Address) => K): Map<K, PlanAction[]> {
  const groups = new Map<K, PlanAction[]>();
  for (const action of actions) append(groups, key(Address.of(action)), action);

  return groups;
}

/** Works out each block again at apply, after what it reads has run, and holds it to the plan. */
export class ApplyVisitor {
  constructor(
    private readonly instances: Instances,
    private readonly modules: ModuleInstances,
    private readonly reader: DataSourceReader,
    private readonly providers: ProviderInstances,
    private readonly reads: BlockReader
  ) {}

  /** Gives the actions of a resource block, checked; the other kinds are resolved or read. */
  async *visit(key: string, node: GraphNode, { named, outputs, resolved, read, byBlock }: Applying, state: State): AsyncGenerator<RunEvent, PlanAction[]> {
    if (node.kind === 'provider') await this.configure(node, state);
    if (node.kind === 'module') this.reads.expandCall('apply', node, state);
    if (node.kind === 'data') yield* this.readData(node, named.get(key), read, state);
    if (node.kind === 'local') this.reads.setLocals('apply', node, state);
    if (node.kind === 'variable') this.reads.checkVariables(node, state);
    // Only this output: a sibling may read a resource made later.
    if (node.kind === 'output') this.resolveOutput(node, { outputs, resolved }, state);

    return node.kind === 'resource' ? this.actionsOf(node.block, node.module, byBlock.get(blockKey(blockAddress(node))) ?? [], state) : [];
  }

  private async configure({ name, block }: Extract<GraphNode, { kind: 'provider' }>, state: State): Promise<void> {
    await this.providers.configure(name, block && { block, read: (value) => this.reads.resolve('apply', value, state, ModuleAddress.root) });
  }

  /**
   * count and for_each are read again at apply, after what they read has run.
   * A plan made from another configuration may name an index or a key they do not give.
   */
  private readKeys(address: Address, block: ResourceBlock, actions: PlanAction[], state: State): void {
    const at = resourceBlockIn(address);
    this.reads.setKeys('apply', at, block, address, state);
    if (this.instances.keysOf(at) === undefined) return;

    for (const action of actions) if (action.key === undefined || !this.instances.hasKey(at, action.key)) throw undeclared(Address.of(action));
  }

  /** A plan has an action for every instance, a no-op for one that stays, so one with none would be silently skipped. */
  private checkEveryInstancePlanned(address: Address, block: ResourceBlock, actions: PlanAction[]): void {
    const keys = this.instances.keysOf(resourceBlockIn(address)) ?? [undefined];
    const planned = new Set(actions.map((action) => action.key));

    for (const key of keys) {
      if (planned.has(key)) continue;

      const instance = new Address(address.module, address.resourceType, address.name, key);
      throw new PlanMismatch(`The plan has no action for ${instance}, which the configuration declares`, block.position, placeOf(spell(block), instance));
    }
  }

  /** The plan's value, or a read now, after what it reads has run. A plan that has neither was made from another configuration. */
  private async *readData(
    node: DataNode,
    named = new Set<string>(),
    { dataSources, dataSensitive }: Pick<Approved, 'dataSources' | 'dataSensitive'>,
    state: State
  ): AsyncGenerator<RunEvent> {
    const { module, block } = node;
    const made = this.modules.of(module).flatMap((instance) => this.reads.dataInstances('apply', block, instance, state));
    const making = new Set(made.map((at) => at.toString()));

    // An instance the module or the count does not make would otherwise be silently skipped.
    for (const address of named) if (!making.has(address)) throw undeclared(address);

    for (const at of made) {
      const address = at.toString();
      if (Object.hasOwn(dataSources, address)) {
        this.reader.use(at, dataSources[address], dataSensitive?.[address]);
        continue;
      }

      // `named` holds a read at apply for each instance with no value.
      if (!named.has(address)) throw new PlanMismatch(`The plan has no value for ${address}, which the configuration declares`, block.position, placeOf(spell(block), at));

      await this.reader.read(node, this.reads.inputsOf('apply', block.attributes, spell(block), at, state), at);
      yield { type: 'read', address };
    }
  }

  /** A saved plan may name a module instance the configuration no longer makes, which would otherwise be silently skipped. */
  private actionsOf(block: ResourceBlock, module: Module, actions: PlanAction[], state: State): PlanAction[] {
    const blocks = this.modules.of(module).map((instance) => new Address(instance, block.resourceType, block.name));
    const byInstance = groupBy(actions, (address) => address.withoutKey().toString());

    const declared = new Set(blocks.map((at) => at.toString()));
    for (const [instance, instanceActions] of byInstance) if (!declared.has(instance)) throw undeclared(Address.of(instanceActions[0]));

    return blocks.flatMap((at) => {
      const instanceActions = byInstance.get(at.toString()) ?? [];
      this.readKeys(at, block, instanceActions, state);
      this.checkEveryInstancePlanned(at, block, instanceActions);

      return instanceActions;
    });
  }

  private resolveOutput(node: OutputNode, { outputs, resolved }: Pick<Applying, 'outputs' | 'resolved'>, state: State): void {
    const value = this.reads.setOutputs('apply', node, state);
    if (value === undefined) return;

    // The saved plan was checked to have every root output before the run.
    const planned = outputs.get(node.name);
    if (planned === undefined) throw new Error(`the plan has no output "${node.name}" to check it against, which is a bug`);

    this.checkOutput(node, value, planned);
    resolved.set(node.name, outputOf(value, node.declared.sensitive));
  }

  /** Held to the plan as a resource's values are before it runs. What the plan could not know may be anything. */
  private checkOutput(node: OutputNode, value: Value, { held, inPlan, hidden }: PlannedOutput): void {
    const off = offPlan({ value: { type: held.type } }, { value: held.value }, { value: value.data });
    const sameType = typeFits(held.type, value.type);
    if (!off && sameType) return;

    const before = hidden ? SENSITIVE : shown(held.value);
    const was = inPlan ? `the plan showed ${node.name} = ${before}` : `the plan left ${node.name} = ${before} as it was`;
    const shownNow = `${shown(value.data)}${sameType ? '' : ' of another type'}`;
    // A value the plan hid is not printed here either.
    const now = hidden ? (off ? 'another value' : 'another type') : shownNow;
    throw new PlanMismatch(`${was}, but it now comes to ${now}. Plan again.`, node.position, placeOf(node.declaration, ModuleAddress.root));
  }
}
