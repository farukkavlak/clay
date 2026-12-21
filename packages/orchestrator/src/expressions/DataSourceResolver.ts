import { Type } from '@clay/provider';
import { DataAddress, InstanceKey, ModuleAddress } from '@clay/core';
import { DataReference, Position, Step } from '@clay/parser';

import { Instances, Repetition } from '../instances/Instances';
import { BlockInKey, Context, dataBlockIn, dataBlockKey, moduleOf } from '../keys';
import { objectOf, sensitiveOf, Value, valueOf, withSensitive } from '../values/Value';
import { Versions } from '../values/Versions';
import { everyType, readInstance } from './references/instance';
import { UnresolvedReferenceError } from './UnresolvedReferenceError';
import { SchemaTable } from '../providers/Schemas';

/** Every instance of a block, as built from its keys, until one of its instances is read again. */
interface EveryRead {
  keys: readonly InstanceKey[];
  version: number;
  value: Value;
}

export class DataSourceResolver {
  /** Built from every instance, so a value built for each reader would make n readers of n instances take n². */
  private readonly everyReads = new Map<BlockInKey, EveryRead>();

  constructor(
    private readonly dataSources: Map<string, Record<string, Value>>,
    // Loaded with the configuration, before any data source is read.
    private readonly dataSchemas: SchemaTable,
    private readonly instances: Instances,
    private readonly versions: Versions
  ) {}

  /** Returns the attribute and the steps still to take into it, the whole instance where the reference names no attribute, or every instance where it names no instance. */
  resolve(reference: DataReference, context: Context, position?: Position): { value: Value; path: Step[] } {
    const module = moduleOf(context);
    // No scope: the error's place names the module.
    const spelled = `data.${reference.type}.${reference.name}`;
    const repetition = this.instances.repetitionOf(dataBlockKey(new DataAddress(module, reference.type, reference.name).block()));
    const { every, key, attribute, path } = readInstance(spelled, reference.path, repetition, position);
    if (every) return { value: this.every(reference, module, every, spelled), path };

    if (repetition && this.keysOf(reference, module) === undefined) throw new UnresolvedReferenceError(`${spelled} is known only once its ${repetition} is read`);

    const dataAttributes = this.read(reference, module, key, spelled);
    if (attribute === undefined) return { value: objectOf(Object.entries(dataAttributes)), path };

    // Plain indexing would find inherited names like `toString`.
    const attrValue = Object.hasOwn(dataAttributes, attribute) ? dataAttributes[attribute] : undefined;
    if (attrValue === undefined) throw new Error(`Attribute "${attribute}" not found on data source "${spelled}"`);

    return { value: attrValue, path };
  }

  /** Not known until its count or for_each is; its type is known before then. */
  private every(reference: DataReference, module: ModuleAddress, repetition: Repetition, spelled: string): Value {
    const type = everyType(repetition, this.dataSchemas.get(reference.type));
    const at = dataBlockIn(new DataAddress(module, reference.type, reference.name));
    const keys = this.instances.keysOf(at);
    if (keys === undefined) throw new UnresolvedReferenceError(`${spelled} is known only once its ${repetition} is read`, type);

    const version = this.versions.of(at);
    const read = this.everyReads.get(at);
    if (read && read.keys === keys && read.version === version) return read.value;

    const value = this.built(reference, module, repetition, keys, type, spelled);
    this.everyReads.set(at, { keys, version, value });
    return value;
  }

  private built(reference: DataReference, module: ModuleAddress, repetition: Repetition, keys: InstanceKey[], type: Type, spelled: string): Value {
    const instances = keys.map((key) => objectOf(Object.entries(this.read(reference, module, key, spelled))));
    const data = instances.map((instance) => instance.data);
    const sensitive = instances.flatMap((instance, index) => sensitiveOf(instance).map((path) => [keys[index], ...path]));

    return withSensitive(valueOf(type, repetition === 'count' ? data : Object.fromEntries(keys.map((key, index) => [key, data[index]]))), sensitive);
  }

  private keysOf(reference: DataReference, module: ModuleAddress): InstanceKey[] | undefined {
    return this.instances.keysOf(dataBlockIn(new DataAddress(module, reference.type, reference.name)));
  }

  private read(reference: DataReference, module: ModuleAddress, key: InstanceKey | undefined, spelled: string): Record<string, Value> {
    const values = this.dataSources.get(new DataAddress(module, reference.type, reference.name, key).toString());
    if (!values) throw new Error(`Data source "${spelled}" not found (or not resolved yet)`);

    return values;
  }
}
