import { Type } from '@clay/provider';
import { Module, ModuleAddress } from '@clay/core';
import { AttributeValue, DataBlock, LocalBlock, ModuleBlock, OutputBlock, Position, ResourceBlock, TypeDefaults, Validation } from '@clay/parser';

import { callIn, NodeKey, WrittenCall, WrittenContext } from '../keys';
import { Value } from '../values/Value';
import { Versions } from '../values/Versions';

/** Resolved where it is written: an input in the call, a default in its own module. */
export interface VariableValue {
  /** Left out only where a check is given no value for a root variable, which is then unknown. */
  value?: AttributeValue;
  /** Where the value is written, or the variable's block where it has none. */
  position: Position;
  context: Module | WrittenCall;
  type?: Type;
  defaults?: TypeDefaults;
  sensitive?: true;
  block: string;
  /** The variable's rules, and its own block, where a mistake in one is placed. */
  validations?: { rules: readonly Validation[]; declaration: string };
}

/** A resource, data source or module call block, and where what it is given is read. */
export interface DeclaredBlock<B = ResourceBlock | DataBlock> {
  block: B;
  context: WrittenContext;
}

const named = (module: Module) => module.toString() || 'the root module';

/** Declarations per module, since every instance has the same ones; the values of locals and outputs per instance, since each has its own. */
export class ScopeManager {
  private readonly variables: Map<string, Map<string, VariableValue>> = new Map();
  private readonly outputs: Map<string, Map<string, Value>> = new Map();
  private readonly declaredLocals: Map<string, Map<string, LocalBlock>> = new Map();
  private readonly locals: Map<string, Map<string, Value>> = new Map();
  private readonly declaredOutputs: Map<string, { types: ReadonlyMap<string, Type>; blocks: ReadonlyMap<string, OutputBlock> }> = new Map();
  private readonly declaredBlocks: Map<NodeKey, DeclaredBlock> = new Map();
  private readonly declaredCalls: Map<NodeKey, DeclaredBlock<ModuleBlock>> = new Map();
  private readonly directories: Map<string, string> = new Map();

  constructor(private readonly versions: Versions) {}

  setVariable(module: Module, name: string, value: VariableValue): void {
    const scope = module.toString();
    if (!this.variables.has(scope)) this.variables.set(scope, new Map());
    this.variables.get(scope)!.set(name, value);
  }

  /** Undefined for a name the module declares no variable for. */
  getVariable(module: Module, name: string): VariableValue | undefined {
    return this.variables.get(module.toString())?.get(name);
  }

  /** The graph refuses an undeclared variable before anything reads one. */
  declaredVariable(module: Module, name: string): VariableValue {
    const variable = this.getVariable(module, name);
    if (variable === undefined) throw new Error(`variable "${name}" is not declared in ${named(module)}, which is a bug`);

    return variable;
  }

  declareLocal(module: Module, local: LocalBlock): void {
    const scope = module.toString();
    if (!this.declaredLocals.has(scope)) this.declaredLocals.set(scope, new Map());
    this.declaredLocals.get(scope)!.set(local.name, local);
  }

  /** The graph refuses an undeclared local before anything reads one. */
  declaredLocal(module: Module, name: string): LocalBlock {
    const local = this.declaredLocals.get(module.toString())?.get(name);
    if (local === undefined) throw new Error(`local "${name}" is not declared in ${named(module)}, which is a bug`);

    return local;
  }

  setLocal(instance: ModuleAddress, name: string, value: Value): void {
    const scope = instance.toString();
    if (!this.locals.has(scope)) this.locals.set(scope, new Map());
    this.locals.get(scope)!.set(name, value);
  }

  getLocal(instance: ModuleAddress, name: string): Value | undefined {
    return this.locals.get(instance.toString())?.get(name);
  }

  setOutput(instance: ModuleAddress, name: string, value: Value): void {
    const scope = instance.toString();
    if (!this.outputs.has(scope)) this.outputs.set(scope, new Map());
    this.outputs.get(scope)!.set(name, value);
    // Nothing reads every instance of the root module.
    if (!instance.isRoot()) this.versions.changed(callIn(instance));
  }

  getOutput(instance: ModuleAddress, name: string): Value | undefined {
    return this.outputs.get(instance.toString())?.get(name);
  }

  /** Declared for each called module when it is loaded. */
  declareOutputs(module: Module, outputs: ReadonlyMap<string, Type>, blocks: ReadonlyMap<string, OutputBlock>): void {
    this.declaredOutputs.set(module.toString(), { types: outputs, blocks });
  }

  outputBlocksOf(module: Module): ReadonlyMap<string, OutputBlock> {
    return this.outputsDeclaredIn(module).blocks;
  }

  /** Per block, not per instance: every instance is given the same values. */
  declareBlock(key: NodeKey, block: DeclaredBlock): void {
    this.declaredBlocks.set(key, block);
  }

  /** Every block is declared at load, before anything reads one. */
  declaredBlock(key: NodeKey): DeclaredBlock {
    const block = this.declaredBlocks.get(key);
    if (block === undefined) throw new Error(`${key} is not declared, which is a bug`);

    return block;
  }

  /** Per call, not per instance of the module that makes it. */
  declareCall(key: NodeKey, call: DeclaredBlock<ModuleBlock>): void {
    this.declaredCalls.set(key, call);
  }

  /** Every module call is declared at load, before anything reads one. */
  declaredCall(key: NodeKey): DeclaredBlock<ModuleBlock> {
    const call = this.declaredCalls.get(key);
    if (call === undefined) throw new Error(`${key} is not declared, which is a bug`);

    return call;
  }

  /** Each output's type, `dynamic` where it names none. */
  outputsOf(module: Module): ReadonlyMap<string, Type> {
    return this.outputsDeclaredIn(module).types;
  }

  /** The graph refuses a call that does not exist before anything reads its outputs. */
  private outputsDeclaredIn(module: Module): { types: ReadonlyMap<string, Type>; blocks: ReadonlyMap<string, OutputBlock> } {
    const outputs = this.declaredOutputs.get(module.toString());
    if (outputs === undefined) throw new Error(`the outputs of ${named(module)} are not declared, which is a bug`);

    return outputs;
  }

  setDirectory(module: Module, directory: string): void {
    this.directories.set(module.toString(), directory);
  }

  /** Every called module is loaded, with its directory, before anything in it is read. */
  getDirectory(module: Module): string {
    const directory = this.directories.get(module.toString());
    if (directory === undefined) throw new Error(`the directory of ${named(module)} is not loaded, which is a bug`);

    return directory;
  }
}
