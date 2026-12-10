import { Address, DataAddress, InstanceKey, ModuleAddress } from '@clay/core';
import { Position } from '@clay/parser';

/**
 * Dependency graph keys. They are built here and never parsed.
 * The graph holds one node per block, not per module instance; a plan walks each node once per instance, pairing the key with the instance's scope.
 * A resource's key is its block address, `type.name`, so other kinds use a `:`, which no name can contain.
 */
export function variableKey(scope: string, name: string): string {
  return scope ? `${scope}.vars:${name}` : `vars:${name}`;
}

export function localKey(scope: string, name: string): string {
  return scope ? `${scope}.locals:${name}` : `locals:${name}`;
}

export function outputKey(scope: string, name: string): string {
  return scope ? `${scope}.outputs:${name}` : `outputs:${name}`;
}

/** Runs before anything inside the module. */
export function callKey(module: ModuleAddress): string {
  const scope = module.caller.toString();

  return scope ? `${scope}.module:${module.name}` : `module:${module.name}`;
}

/** Left out for the default instance, as state and the plan leave it out. */
export const aliasIn = (alias: string | undefined): { alias?: string } => (alias === undefined ? {} : { alias });

/** No address has a `:`, so this is apart from every block; only the root module has providers. */
export function providerKey(name: string, alias: string | undefined): string {
  return alias === undefined ? `provider:${name}` : `provider:${name}.${alias}`;
}

/** Shared by every instance of the resource, in every instance of its module. */
export function blockKey(address: Address): string {
  return new Address(address.module.withoutKeys(), address.resourceType, address.name).toString();
}

/** Apart from a resource's key, since a data source and a resource may share a type and a name. */
export function dataSourceKey(scope: string, type: string, name: string): string {
  return scope ? `${scope}.data:${type}.${name}` : `data:${type}.${name}`;
}

/** A data source's block in its module instance, where its count or for_each is read; shared by every instance it makes there. */
export function dataBlockIn(at: DataAddress): string {
  return dataSourceKey(at.module.toString(), at.type, at.name);
}

/** One instance of the data source at `at` for each key its count or for_each gave. */
export function dataInstancesOf(at: DataAddress, keys: readonly InstanceKey[]): DataAddress[] {
  return keys.map((key) => new DataAddress(at.module, at.type, at.name, key));
}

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

/** An import block has no name, so it is keyed by where it is written. */
export function importKey({ file, line, column }: Position): string {
  return `import:${file}:${line}:${column}`;
}

/** One item of an import block's for_each, which `each` reads; an import is in the root module. */
export class ImportItem {
  constructor(
    public readonly block: string,
    public readonly key: string
  ) {}
}

/** A resource instance, a data source instance, a module (its variables, locals and outputs), a module call, or an item an import reads. */
export type Context = Address | DataAddress | ModuleAddress | ModuleCall | ImportItem;

export function moduleOf(context: Context): ModuleAddress {
  if (context instanceof Address || context instanceof DataAddress) return context.module;
  if (context instanceof ImportItem) return ModuleAddress.root;

  return context instanceof ModuleCall ? context.caller : context;
}

/** `module.a.module.b` two modules deep, `''` at the root. */
export function scopeOf(context: Context): string {
  return moduleOf(context).toString();
}

/** Undefined for a module's own values, which belong to no instance. */
export function instanceKeyOf(context: Context): InstanceKey | undefined {
  if (context instanceof ModuleCall) return context.instance.path.at(-1)?.key;
  if (context instanceof ImportItem) return context.key;

  return context instanceof Address || context instanceof DataAddress ? context.key : undefined;
}

/** `module.a[1]` for `module.a[1].module.b[0]` and `module.a`. */
export function enclosing(instance: ModuleAddress, module: ModuleAddress): ModuleAddress {
  return new ModuleAddress(instance.path.slice(0, module.path.length));
}

/** An input is read in the call that makes the instance, anything else in the instance itself. */
export function contextIn(context: ModuleAddress | ModuleCall, instance: ModuleAddress): ModuleAddress | ModuleCall {
  return context instanceof ModuleCall ? new ModuleCall(instance) : enclosing(instance, context);
}
