import { DataAddress, ModuleAddress, State } from '@clay/core';
import { unknownPaths } from '@clay/provider';
import { AttributeValue, DataBlock, ResourceBlock, spell, Statement } from '@clay/parser';

import { ScopeManager } from '../config/ScopeManager';
import { ReferenceResolver } from '../expressions/ReferenceResolver';
import { unknownOf, UnresolvedReferenceError } from '../expressions/UnresolvedReferenceError';
import { countFrom } from '../instances/count';
import { eachFrom } from '../instances/forEach';
import { LocalNode, ModuleNode, OutputNode, ValueNode } from '../graph/nodes';
import { Instances } from '../instances/Instances';
import { ModuleInstances } from '../instances/ModuleInstances';
import { NotKnownYet } from '../instances/NotKnownYet';
import { BlockInKey, Context, contextIn, dataBlockIn, dataInstancesOf } from '../keys';
import { tryAt } from '../place';
import { spelled } from '../spelled';
import { outputAs } from '../values/declared';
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

/** Everything an apply reads has run, so nothing the user wrote leaves a part not known. */
function wholeKnown(value: Value): Value {
  const [path] = unknownPaths(value.data);
  if (path) throw new Error(`${spelled(['the value', ...path])} is still not known at the apply, which is a bug`);

  return value;
}

/** What a check, a plan and an apply read and work out in the same way, but for a value not known yet. */
export class BlockReader {
  constructor(
    private readonly scopes: ScopeManager,
    private readonly resolver: ReferenceResolver,
    private readonly instances: Instances,
    private readonly modules: ModuleInstances
  ) {}

  /** A value only the apply knows reads as unknown before it, and none is left at an apply. */
  resolve(walk: Walk, value: AttributeValue, state: State, context: Context): Value {
    try {
      const read = this.resolver.resolveValue(value, state, context);
      return walk === 'apply' ? wholeKnown(read) : read;
    } catch (error) {
      if (walk === 'apply' || !(error instanceof UnresolvedReferenceError)) throw error;
      return unknownOf(error);
    }
  }

  /** For count and for_each, read before any instance exists. Undefined where only an apply knows it and a check reads it. */
  readAt<T>(walk: Walk, value: AttributeValue, block: Statement, context: Context, state: State, read: (value: Value) => T): T | undefined {
    const parse = walk === 'check' ? orLater(read) : read;

    return tryAt(value.position, spell(block), context, () => parse(this.resolve(walk, value, state, context)));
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
    const read = (value: AttributeValue) => tryAt(value.position, declaration, context, () => this.resolve(walk, value, state, context));

    return Object.fromEntries(Object.entries(attributes).map(([name, value]) => [name, read(value)]));
  }

  /** Set in every instance, so every reader in one sees one value. */
  setLocals(walk: Walk, node: LocalNode, state: State): void {
    for (const instance of this.modules.of(node.module)) {
      const context = contextIn(node.context, instance);
      const value = tryAt(node.position, node.declaration, context, () => this.resolve(walk, node.value, state, context));
      this.scopes.setLocal(instance, node.name, value);
    }
  }

  /** Each reader resolves it again; read here so its type and rules check it even where nothing reads it. */
  checkVariables(node: ValueNode, state: State): void {
    for (const instance of this.modules.of(node.module)) this.resolver.resolveVariable(node.name, instance, state);
  }

  /** Gives the root module's value, the only one that leaves the configuration. */
  setOutputs(walk: Walk, node: OutputNode, state: State): Value | undefined {
    let leaving: Value | undefined;
    for (const instance of this.modules.of(node.module)) {
      const value = this.outputIn(walk, node, instance, state);
      this.scopes.setOutput(instance, node.name, value);
      if (instance.isRoot()) leaving = value;
    }

    return leaving;
  }

  private outputIn(walk: Walk, node: OutputNode, instance: ModuleAddress, state: State): Value {
    const context = contextIn(node.context, instance);
    const read = (value: AttributeValue) => this.resolve(walk, value, state, context);

    return tryAt(node.position, node.declaration, context, () => outputAs(node.name, read(node.value), node.declared, read, { root: instance.isRoot(), maybe: walk !== 'check' }));
  }
}
