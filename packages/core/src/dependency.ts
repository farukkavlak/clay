import { Address } from './Address';
import { BlockAddress } from './BlockAddress';
import { ModuleAddress, ModuleStep } from './ModuleAddress';

/*
 * A dependency names a block, with no key, and the module instances its reader shares with it: a module step with a key is that instance,
 * one without is every instance. So an object keeps one for each block it read, however many instances the block has.
 */

/** By name only: a block's module carries no keys, so the reader's keys are what it shares. */
function sharedDepth(block: ModuleAddress, reader: ModuleAddress): number {
  let depth = 0;
  while (depth < block.path.length && depth < reader.path.length && block.path[depth].name === reader.path[depth].name) depth += 1;

  return depth;
}

/** What a reader in module instance `reader` keeps on `block`: `module.a[1].x.y` read from `module.a[1]`, `module.a.x.y` from the root. */
export function dependencyOn(block: BlockAddress, reader: ModuleAddress): Address {
  const { module, resourceType, name } = Address.unkeyed(block);
  const depth = sharedDepth(module, reader);
  const path = module.path.map((step, index) => (index < depth ? reader.path[index] : { name: step.name }));

  return new Address(new ModuleAddress(path), resourceType, name);
}

export function covers(dependency: Address, object: Address): boolean {
  const steps = dependency.module.path;
  const at = object.module.path;
  if (dependency.resourceType !== object.resourceType || dependency.name !== object.name || steps.length !== at.length) return false;

  return steps.every((step, index) => step.name === at[index].name && (step.key === undefined || step.key === at[index].key));
}

/**
 * Each dependency that covers `object`: every module step with a key named with it or without, the resource with none. Spelled out, so
 * a dependency is looked up, not held against every object; two for each keyed module step, and modules are seldom nested deep.
 */
export function dependenciesCovering(object: Address): Address[] {
  let paths: ModuleStep[][] = [[]];
  for (const step of object.module.path)
    paths = paths.flatMap((path) =>
      step.key === undefined
        ? [[...path, step]]
        : [
            [...path, step],
            [...path, { name: step.name }],
          ]
    );

  return paths.map((path) => new Address(new ModuleAddress(path), object.resourceType, object.name));
}

/** `to`'s block, keyed only at the module steps where `dependency` names one instance, so it covers what `dependency` covered there. */
export function movedDependency(dependency: Address, to: Address): Address {
  const path = to.module.path.map((step, index) => (dependency.module.path[index]?.key === undefined ? { name: step.name } : step));

  return new Address(new ModuleAddress(path), to.resourceType, to.name);
}
