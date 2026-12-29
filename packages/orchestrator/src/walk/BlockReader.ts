import { DataAddress, ModuleAddress, State } from '@clay/core';
import { AttributeValue, DataBlock, ResourceBlock, spell, Statement } from '@clay/parser';

import { ReferenceResolver } from '../expressions/ReferenceResolver';
import { unknownOf, UnresolvedReferenceError } from '../expressions/UnresolvedReferenceError';
import { countFrom } from '../instances/count';
import { eachFrom } from '../instances/forEach';
import { ModuleNode } from '../graph/nodes';
import { Instances } from '../instances/Instances';
import { ModuleInstances } from '../instances/ModuleInstances';
import { NotKnownYet } from '../instances/NotKnownYet';
import { BlockInKey, Context, dataBlockIn, dataInstancesOf } from '../keys';
import { tryAt } from '../place';
import { Value } from '../values/Value';

/** A plan reads the data sources it can and refuses a count or for_each only an apply knows; a check reads none and accepts one. */
export type PlanWalk = 'plan' | 'check';

/** An apply knows every value it reads, so one it does not know is refused. */
export type Walk = PlanWalk | 'apply';

/** Undefined where only an apply knows it. */
function orLater<T>(parse: (value: Value) => T): (value: Value) => T | undefined {
  return (value): T | undefined => {
    try {
      return parse(value);
    } catch (error) {
      if (!(error instanceof NotKnownYet)) throw error;
      return undefined;
    }
  };
}

/** What a check, a plan and an apply read of a block in the same way, but for a value not known yet. */
export class BlockReader {
  constructor(
    private readonly resolver: ReferenceResolver,
    private readonly instances: Instances,
    private readonly modules: ModuleInstances
  ) {}

  /** For a check or a plan, where a value only the apply knows reads as unknown. */
  resolveOrUnknown(value: AttributeValue, state: State, context: Context): Value {
    try {
      return this.resolver.resolveValue(value, state, context);
    } catch (error) {
      if (!(error instanceof UnresolvedReferenceError)) throw error;
      return unknownOf(error);
    }
  }

  /** For count and for_each, read before any instance exists. Undefined where only an apply knows it and a check reads it. */
  readAt<T>(walk: Walk, value: AttributeValue, block: Statement, context: Context, state: State, read: (value: Value) => T): T | undefined {
    const parse = walk === 'check' ? orLater(read) : read;

    return tryAt(value.position, spell(block), context, () => parse(this.valueIn(walk, value, state, context)));
  }

  /** Left unset where a check reads what only an apply knows: the block makes no instance, and what reads it is not known yet. */
  setKeys(walk: Walk, key: BlockInKey, block: ResourceBlock | DataBlock, context: Context, state: State): void {
    const count = block.count && this.readAt(walk, block.count, block, context, state, countFrom);
    const each = block.forEach && this.readAt(walk, block.forEach, block, context, state, eachFrom);

    if (count !== undefined) this.instances.setCount(key, count);
    if (each !== undefined) this.instances.setEach(key, each);
  }

  /** The instances a data source has in one instance of its module. */
  dataInstances(walk: Walk, block: DataBlock, module: ModuleAddress, state: State): DataAddress[] {
    const at = new DataAddress(module, block.dataSourceType, block.name);
    if (!block.count && !block.forEach) return [at];

    const blockIn = dataBlockIn(at);
    this.setKeys(walk, blockIn, block, at, state);
    return dataInstancesOf(at, this.instances.keysOf(blockIn) ?? []);
  }

  expandCall(walk: Walk, { module, block }: ModuleNode, state: State): void {
    this.modules.expandCall(module, block, (value, parse, caller) => this.readAt(walk, value, block, caller, state, parse));
  }

  /** What a block or a provisioner is given, read one value at a time, so an error points at the value and not at the block. */
  inputsOf(walk: Walk, attributes: Record<string, AttributeValue>, declaration: string, context: Context, state: State): Record<string, Value> {
    const read = (value: AttributeValue) => tryAt(value.position, declaration, context, () => this.valueIn(walk, value, state, context));

    return Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, read(value)]));
  }

  private valueIn(walk: Walk, value: AttributeValue, state: State, context: Context): Value {
    return walk === 'apply' ? this.resolver.resolveValue(value, state, context) : this.resolveOrUnknown(value, state, context);
  }
}
