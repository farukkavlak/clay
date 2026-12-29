import { Address, BlockAddress, DataAddress, dependenciesCovering, dependencyOn, ModuleAddress, State } from '@clay/core';
import { Graph } from '@clay/graph';
import { DataBlock, spell } from '@clay/parser';

import { DataNode, GraphNode, resourceDependencies } from '../graph/nodes';
import { Instances } from '../instances/Instances';
import { ModuleInstances } from '../instances/ModuleInstances';
import { dataBlockIn, dataInstancesOf, NodeKey, resourceBlockIn } from '../keys';
import { tryAt } from '../place';
import { inOrder } from '../providers/Limit';
import { Planned } from '../values/Planned';
import { Value } from '../values/Value';
import { DataSourceReader } from './DataSourceReader';
import { PlanReader, Walk } from './PlanReader';

/** What a data source instance read, or nothing where it waits for the apply. */
export interface DataRead {
  at: DataAddress;
  read?: Record<string, Value>;
}

/** Each object of a block a data source reads that the state holds and the configuration no longer makes, and each deposed one. */
function destroyed(blocks: BlockAddress[], made: ReadonlyMap<string, Address>, state: State): Address[] {
  const left = Object.entries(state.resources).filter(
    ([key, { resourceType, name }]) => blocks.some((block) => block.resourceType === resourceType && block.name === name) && !made.has(key)
  );

  return [...left.map(([, resource]) => Address.of(resource)), ...Object.keys(state.deposed ?? {}).map((key) => Address.parse(key))];
}

/** Reads each data source at plan, or leaves it to the apply where what it reads changes. */
export class DataPlanner {
  constructor(
    private readonly instances: Instances,
    private readonly modules: ModuleInstances,
    private readonly planned: Planned,
    private readonly reader: DataSourceReader,
    private readonly reads: PlanReader
  ) {}

  /** Each module instance reads its own, and waits for the apply on its own. A check reads none. */
  async plan(key: NodeKey, node: DataNode, graph: Graph<GraphNode, NodeKey>, state: State, walk: Walk): Promise<DataRead[]> {
    const blocks = resourceDependencies(graph, key);
    const changing = walk === 'check' ? undefined : this.changing(blocks, state);
    const waits = (instance: ModuleAddress) => changing === undefined || blocks.some((block) => changing.has(dependencyOn(block, instance).toString()));
    const reads = await inOrder(this.modules.of(node.module).map((instance) => this.readIn(node, instance, state, walk, waits(instance))));

    return reads.flat();
  }

  private async readIn(node: DataNode, instance: ModuleAddress, state: State, walk: Walk, waits: boolean): Promise<DataRead[]> {
    return inOrder(this.dataInstances(node.block, instance, state, walk).map((at) => this.readData(node, at, state, waits)));
  }

  private async readData(node: DataNode, at: DataAddress, state: State, waits: boolean): Promise<DataRead> {
    const inputs = this.resolveInputs(node.block, state, at);
    if (!waits) return { at, read: await this.reader.read(node, inputs, at) };

    await this.reader.defer(node.block, inputs, at);
    return { at };
  }

  /** Its count or for_each is read in its module instance before any instance exists. */
  private dataInstances(block: DataBlock, module: ModuleAddress, state: State, walk: Walk): DataAddress[] {
    const at = new DataAddress(module, block.dataSourceType, block.name);
    if (!block.count && !block.forEach) return [at];

    const blockIn = dataBlockIn(at);
    this.reads.setKeys(walk, blockIn, block, at, state);
    return dataInstancesOf(at, this.instances.keysOf(blockIn) ?? []);
  }

  /**
   * The dependencies that cover an object the apply changes or destroys. A module instance that reads through one waits: read now, it would
   * see the world before the apply. A value not known yet comes only from such a change, so what is read now has its inputs known.
   */
  private changing(blocks: BlockAddress[], state: State): Set<string> {
    if (blocks.length === 0) return new Set();

    const made = new Map(blocks.flatMap((block) => this.instancesOf(block)).map((instance) => [instance.toString(), instance]));
    const changed = [...made].filter(([key]) => this.planned.get(key)?.changes === true).map(([, instance]) => instance);

    return new Set([...changed, ...destroyed(blocks, made, state)].flatMap((object) => dependenciesCovering(object).map(String)));
  }

  /** One value at a time, so an error points at the value, not the block. */
  private resolveInputs(block: DataBlock, state: State, at: DataAddress): Record<string, Value> {
    const declaration = spell(block);

    return Object.fromEntries(
      Object.entries(block.attributes).map(([name, value]) => [name, tryAt(value.position, declaration, at, () => this.reads.resolveOrUnknown(value, state, at))])
    );
  }

  private instancesOf({ module, resourceType, name }: BlockAddress): Address[] {
    return this.modules.of(module).flatMap((instance) => this.instancesIn(new Address(instance, resourceType, name)));
  }

  private instancesIn(block: Address): Address[] {
    const keys = this.instances.keysOf(resourceBlockIn(block));
    if (keys === undefined) return [block];

    return keys.map((key) => new Address(block.module, block.resourceType, block.name, key));
  }
}
