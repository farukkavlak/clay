import { DataBlockAddress } from './DataBlockAddress';
import { InstanceKey, ModuleAddress, spellKey } from './ModuleAddress';
import { checkNames, invalid, readModules, readSegments, Refuse } from './readAddress';

/** A data source instance, `module.m[0].data.local_file.f[1]`, as a plan names it. */
export class DataAddress {
  public readonly module: ModuleAddress;
  public readonly type: string;
  public readonly name: string;
  public readonly key?: InstanceKey;

  constructor(module: ModuleAddress, type: string, name: string, key?: InstanceKey) {
    this.module = module;
    this.type = type;
    this.name = name;
    this.key = key;
  }

  /** The instance a read as written stands in for every instance of `block`, with no key on it or on its module. */
  static unkeyed(block: DataBlockAddress): DataAddress {
    return new DataAddress(ModuleAddress.unkeyed(block.module), block.type, block.name);
  }

  /** The block every instance of this one is made from. */
  block(): DataBlockAddress {
    return new DataBlockAddress(this.module.module(), this.type, this.name);
  }

  /** A caller's `refuse` says why the input is not a data source, in its own words. */
  static parse(input: string, refuse: Refuse = invalid(input)): DataAddress {
    const { module, rest } = readModules(readSegments(input, refuse), refuse);
    const [data, type, name] = rest;

    // Only the name takes an index or a key, as `data.local_file.f[0]`.
    if (rest.length !== 3 || data.name !== 'data' || data.key !== undefined || type.key !== undefined) refuse('a data source is named data, its type and its name');
    checkNames(module, type.name, name.name, refuse);

    return new DataAddress(module, type.name, name.name, name.key);
  }

  toString(): string {
    return this.module.qualify(`data.${this.type}.${this.name}${spellKey(this.key)}`);
  }
}
