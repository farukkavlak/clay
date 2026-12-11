import { Address, covers, DataAddress, dependencyOn, ModuleAddress, State } from '@clay/core';
import { Graph } from '@clay/graph';
import { DataBlock, spell } from '@clay/parser';

import { DependencyGraphBuilder } from '../graph/DependencyGraphBuilder';
import { DataNode, GraphNode } from '../graph/nodes';
import { Instances } from '../instances/Instances';
import { ModuleInstances } from '../instances/ModuleInstances';
import { dataBlockIn, dataInstancesOf } from '../keys';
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

/** Each object the state holds that the configuration no longer makes, and each deposed one, is destroyed by the apply. */
function destroysAny(blocks: string[], module: ModuleAddress, made: ReadonlySet<string>, state: State): boolean {
  const dependencies = blocks.map((block) => dependencyOn(Address.parse(block), module));
  const left = [...Object.keys(state.resources).filter((key) => !made.has(key)), ...Object.keys(state.deposed ?? {})];

  return left.some((key) => dependencies.some((dependency) => covers(dependency, Address.parse(key))));
}

/** Reads each data source at plan, or leaves it to the apply where what it reads changes. */
export class DataPlanner {
  constructor(
    private readonly graphBuilder: DependencyGraphBuilder,
    private readonly instances: Instances,
    private readonly modules: ModuleInstances,
    private readonly planned: Planned,
    private readonly reader: DataSourceReader,
    private readonly reads: PlanReader
  ) {}

  /** Each module instance reads its own, and waits for the apply on its own. A check reads none. */
  async plan(key: string, node: DataNode, graph: Graph<GraphNode>, state: State, walk: Walk): Promise<DataRead[]> {
    const blocks = this.graphBuilder.resourceDependencies(graph, key);
    const reads = await inOrder(this.modules.of(node.module).map((instance) => this.readIn(node, blocks, instance, state, walk)));

    return reads.flat();
  }

  private async readIn(node: DataNode, blocks: string[], instance: ModuleAddress, state: State, walk: Walk): Promise<DataRead[]> {
    const waits = walk === 'check' || this.waitsForApply(blocks, instance, state);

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
   * Read now, it would see the world before the apply changes or destroys a resource it reads, even through a variable, a local or an output.
   * A value not known yet comes only from such a change, so its inputs are known whenever it is read now.
   */
  private waitsForApply(blocks: string[], module: ModuleAddress, state: State): boolean {
    const made = this.instancesOf(blocks, module);

    return made.some((instance) => this.planned.get(instance)?.changes === true) || destroysAny(blocks, module, new Set(made), state);
  }

  /** One value at a time, so an error points at the value, not the block. */
  private resolveInputs(block: DataBlock, state: State, at: DataAddress): Record<string, Value> {
    const declaration = spell(block);

    return Object.fromEntries(
      Object.entries(block.attributes).map(([name, value]) => [name, tryAt(value.position, declaration, at, () => this.reads.resolveOrUnknown(value, state, at))])
    );
  }

  /** Only instances in the reader's own module instance: `module.a[0]` reads from `module.a[0]`, never `module.a[1]`. */
  private instancesOf(blocks: string[], reader: ModuleAddress): string[] {
    return blocks.flatMap((block) => {
      const read = Address.parse(block);
      const dependency = dependencyOn(read, reader);

      return this.modules
        .of(read.module)
        .map((instance) => new Address(instance, read.resourceType, read.name))
        .filter((instance) => covers(dependency, instance))
        .flatMap((instance) => this.instancesIn(instance));
    });
  }

  private instancesIn(block: Address): string[] {
    const keys = this.instances.keysOf(block.toString());
    if (keys === undefined) return [block.toString()];

    return keys.map((key) => new Address(block.module, block.resourceType, block.name, key).toString());
  }
}
