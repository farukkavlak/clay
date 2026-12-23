import { Address, BlockAddress, DataAddress, DataBlockAddress, InstanceKey, Module, ModuleAddress } from '@clay/core';
import { Position } from '@clay/parser';

/** Module inputs are read in the caller, for one module instance, whose key is `count.index` or `each.key`. */
export class ModuleCall {
  constructor(public readonly instance: ModuleAddress) {}

  get caller(): ModuleAddress {
    return this.instance.caller;
  }

  /** As `module.a[1].module.b`, shared by every instance it makes there. */
  get call(): ModuleAddress {
    return this.caller.child(this.instance.name);
  }
}

/** One item of an import block's for_each, which `each` reads; an import is in the root module. */
export class ImportItem {
  constructor(
    public readonly block: BlockInKey,
    public readonly key: string
  ) {}
}

/** A resource instance, a data source instance, a module (its variables, locals and outputs), a module call, or an item an import reads. */
export type Context = Address | DataAddress | ModuleAddress | ModuleCall | ImportItem;

/** A module call as the configuration writes it, for every instance of `callee` it makes; the inputs are read in the caller. */
export class WrittenCall {
  constructor(public readonly callee: Module) {}

  get caller(): Module {
    return this.callee.caller;
  }
}

/** Where a value is written: a resource or data source block, a module (its variables, locals and outputs), or a module call. No instance of it is meant. */
export type WrittenContext = BlockAddress | DataBlockAddress | Module | WrittenCall;

/** The instance a read as written stands in for every instance, with no key on it or on its module. */
export function unkeyed(context: WrittenContext): Context {
  if (context instanceof BlockAddress) return Address.unkeyed(context);
  if (context instanceof DataBlockAddress) return DataAddress.unkeyed(context);

  return context instanceof WrittenCall ? new ModuleCall(ModuleAddress.unkeyed(context.callee)) : ModuleAddress.unkeyed(context);
}

export function moduleOf(context: Context): ModuleAddress;
export function moduleOf(context: WrittenContext): Module;
export function moduleOf(context: Context | WrittenContext): ModuleAddress | Module;
export function moduleOf(context: Context | WrittenContext): ModuleAddress | Module {
  if (context instanceof ImportItem) return ModuleAddress.root;
  if (context instanceof ModuleAddress || context instanceof Module) return context;

  return context instanceof ModuleCall || context instanceof WrittenCall ? context.caller : context.module;
}

/** Undefined for a module's own values, which belong to no instance. */
export function instanceKeyOf(context: Context): InstanceKey | undefined {
  if (context instanceof ModuleCall) return context.instance.key;
  if (context instanceof ImportItem) return context.key;

  return context instanceof Address || context instanceof DataAddress ? context.key : undefined;
}

/** An input is read in the call that makes the instance, anything else in the instance itself. */
export function contextIn(context: Module | WrittenCall, instance: ModuleAddress): ModuleAddress | ModuleCall {
  return context instanceof WrittenCall ? new ModuleCall(instance) : instance;
}

/** A graph node's key, which only the builders below make, so a key of another kind is refused where a node key is wanted. */
declare const node: unique symbol;
export type NodeKey = string & { readonly [node]: true };

const nodeKey = (key: string): NodeKey => key as NodeKey;

/** A block's key in one module instance, which keeps the keys of that instance; the keys, values and version tables hold these. */
declare const blockIn: unique symbol;
export type BlockInKey = string & { readonly [blockIn]: true };

const blockInKey = (key: string): BlockInKey => key as BlockInKey;

/** A resource's block in its module instance, where its count or for_each is read; shared by every instance it makes there. */
export function resourceBlockIn(address: Address): BlockInKey {
  return blockInKey(address.withoutKey().toString());
}

/** A call as its caller holds it, `module.a[1].module:b` in an instance or `module.a.module:b` as written. */
const spellCall = (caller: Module | ModuleAddress, name: string) => caller.qualify(`module:${name}`);

/** The call in one instance of its caller; shared by every instance it makes there. */
export function callIn(module: ModuleAddress): BlockInKey {
  return blockInKey(spellCall(module.caller, module.name));
}

/** A data source as its module holds it, `module.a[1].data:local_file.f` in an instance or `module.a.data:local_file.f` as written. */
const spellData = (module: Module | ModuleAddress, type: string, name: string) => module.qualify(`data:${type}.${name}`);

/** A data source's block in its module instance, where its count or for_each is read; shared by every instance it makes there. */
export function dataBlockIn(at: DataAddress): BlockInKey {
  return blockInKey(spellData(at.module, at.type, at.name));
}

/** An import block has no name, so it is keyed by where it is written; it is in the root module. */
export function importBlockIn({ file, line, column }: Position): BlockInKey {
  return blockInKey(`import:${file}:${line}:${column}`);
}

/**
 * Dependency graph keys. They are built here and never parsed.
 * The graph holds one node per block, not per module instance, so each builder takes the module as written; a plan walks each node once per
 * instance, pairing the key with the instance's scope.
 * A resource's key is its block address, `type.name`, so other kinds use a `:`, which no name can contain.
 */
export function variableKey(module: Module, name: string): NodeKey {
  return nodeKey(module.qualify(`vars:${name}`));
}

export function localKey(module: Module, name: string): NodeKey {
  return nodeKey(module.qualify(`locals:${name}`));
}

export function outputKey(module: Module, name: string): NodeKey {
  return nodeKey(module.qualify(`outputs:${name}`));
}

/** Runs before anything inside the module. */
export function callKey(module: Module): NodeKey {
  return nodeKey(spellCall(module.caller, module.name));
}

/** Left out for the default instance, as state and the plan leave it out. */
export const aliasIn = (alias: string | undefined): { alias?: string } => (alias === undefined ? {} : { alias });

/** No address has a `:`, so this is apart from every block; only the root module has providers. */
export function providerKey(name: string, alias: string | undefined): NodeKey {
  return nodeKey(alias === undefined ? `provider:${name}` : `provider:${name}.${alias}`);
}

/** Shared by every instance of the resource, in every instance of its module. */
export function blockKey(block: BlockAddress): NodeKey {
  return nodeKey(block.toString());
}

/** Apart from a resource's key, since a data source and a resource may share a type and a name. */
export function dataBlockKey({ module, type, name }: DataBlockAddress): NodeKey {
  return nodeKey(spellData(module, type, name));
}

/** One instance of the data source at `at` for each key its count or for_each gave. */
export function dataInstancesOf(at: DataAddress, keys: readonly InstanceKey[]): DataAddress[] {
  return keys.map((key) => new DataAddress(at.module, at.type, at.name, key));
}
