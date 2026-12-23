import { InstanceKey, ModuleAddress, ModuleStep, spellKey } from './ModuleAddress';
import { BlockAddress } from './BlockAddress';
import { AddressError, checkName, checkNames, invalid, readModules, readSegments, Refuse } from './readAddress';

export class Address {
  public readonly module: ModuleAddress;
  public readonly resourceType: string;
  public readonly name: string;
  public readonly key?: InstanceKey;

  constructor(module: ModuleAddress, resourceType: string, name: string, key?: InstanceKey) {
    this.module = module;
    this.resourceType = resourceType;
    this.name = name;
    this.key = key;
  }

  static of(resource: { modulePath?: readonly ModuleStep[]; resourceType: string; name: string; key?: InstanceKey }): Address {
    return new Address(new ModuleAddress(resource.modulePath || []), resource.resourceType, resource.name, resource.key);
  }

  /** The instance a read as written stands in for every instance of `block`, with no key on it or on its module. */
  static unkeyed(block: BlockAddress): Address {
    return new Address(ModuleAddress.unkeyed(block.module), block.resourceType, block.name);
  }

  /** Every part of the address, so a state entry or plan action built from it drops none. */
  fields(): { modulePath: readonly ModuleStep[]; resourceType: string; name: string; key?: InstanceKey } {
    return { modulePath: this.module.path, resourceType: this.resourceType, name: this.name, key: this.key };
  }

  withoutKey(): Address {
    return new Address(this.module, this.resourceType, this.name);
  }

  /** The block every instance of this one is made from. */
  block(): BlockAddress {
    return new BlockAddress(this.module.module(), this.resourceType, this.name);
  }

  /**
   * Where state may hold this instance if count was added or removed on the resource or a module above it since.
   * `a` for `a[0]`, `a[0]` for `a`, and `module.m[0].a[0]`, `module.m.a` or `module.m.a[0]` for `module.m[0].a`. `[1]` and `["x"]` have none.
   */
  countCounterparts(): Address[] {
    const own = [...this.module.path.map((step) => step.key), this.key];
    let found: (InstanceKey | undefined)[][] = [[]];

    for (const key of own)
      found = found.flatMap((keys) =>
        key === 0 || key === undefined
          ? [
              [...keys, key],
              [...keys, key === 0 ? undefined : 0],
            ]
          : [[...keys, key]]
      );

    // The first is the instance itself.
    return found.slice(1).map((keys) => this.withKeys(keys));
  }

  /** One key per module on the path, then the resource's. */
  private withKeys(keys: (InstanceKey | undefined)[]): Address {
    const module = new ModuleAddress(this.module.path.map(({ name }, index) => (keys[index] === undefined ? { name } : { name, key: keys[index] })));
    return new Address(module, this.resourceType, this.name, keys.at(-1));
  }

  /** A caller's `refuse` says why the input is not an address, in its own words. */
  static parse(input: string, refuse: Refuse = invalid(input)): Address {
    const { module, rest } = readModules(readSegments(input, refuse), refuse);
    const [type, name] = rest;

    if (rest.length < 2) refuse('an address ends with a type and a name');
    if (type.key !== undefined) refuse('a key comes after the name');
    if (rest.length > 2) refuse(`nothing may follow the name "${name.name}"`);
    checkNames(module, type.name, name.name, refuse);

    return new Address(module, type.name, name.name, name.key);
  }

  toString(): string {
    return this.module.qualify(`${this.resourceType}.${this.name}${spellKey(this.key)}`);
  }
}

/** A resource or an instance, or a module call or a module instance, as a `moved` block names what moves. */
export function parseMovable(input: string, refuse: Refuse = invalid(input)): Address | ModuleAddress {
  const { module, rest } = readModules(readSegments(input, refuse), refuse);
  if (rest.length > 0) return Address.parse(input, refuse);

  for (const step of module.path) checkName(step.name, refuse);
  return module;
}

export function isAddress(text: string): boolean {
  try {
    return Address.parse(text).toString() === text;
  } catch (error) {
    if (error instanceof AddressError) return false;

    throw error;
  }
}
