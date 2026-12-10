import { InstanceKey, ModuleAddress } from '@clay/core';
import { AttributeValue, ModuleBlock } from '@clay/parser';

import { countFrom, indexesOf } from './count';
import { eachFrom } from './forEach';
import { Repetition } from './Instances';
import { Value } from '../values/Value';

/** Undefined where only an apply knows the value. */
export type ReadIn = <T>(value: AttributeValue, parse: (value: Value) => T, caller: ModuleAddress) => T | undefined;

/** The keys of a call whose count or for_each only an apply knows: it makes no instance, and its keys stay unset. */
export const LATER = 'later';

function indexesOrLater(count: number | undefined): InstanceKey[] | typeof LATER {
  return count === undefined ? LATER : indexesOf(count);
}

/** Each module has one instance per instance of its caller, or one per key its call gives there. */
export class ModuleInstances {
  private readonly repetitions = new Map<string, Repetition>();
  private readonly instances = new Map<string, ModuleAddress[]>();
  private readonly keys = new Map<string, InstanceKey[]>();
  /** The keys again, so a key is looked up without walking every instance. */
  private readonly keySets = new Map<string, Set<InstanceKey>>();
  private readonly values = new Map<string, Map<string, Value>>();

  declare(module: ModuleAddress, repetition: Repetition): void {
    this.repetitions.set(module.toString(), repetition);
  }

  repetitionOf(module: ModuleAddress): Repetition | undefined {
    return this.repetitions.get(module.toString());
  }

  /** `keysIn` returns undefined for a call with neither count nor for_each. */
  expand(caller: ModuleAddress, name: string, keysIn: (instance: ModuleAddress) => InstanceKey[] | typeof LATER | undefined): void {
    const made = this.of(caller).flatMap((instance) => {
      const keys = keysIn(instance);
      if (keys === undefined) return [instance.child(name)];
      if (keys === LATER) return [];

      this.setKeys(instance.child(name), keys);
      return keys.map((key) => instance.child(name, key));
    });

    this.instances.set(caller.child(name).toString(), made);
  }

  expandCall(caller: ModuleAddress, block: ModuleBlock, read: ReadIn): void {
    const { count, forEach } = block;

    this.expand(caller, block.name, (instance) => {
      if (count) return indexesOrLater(read(count, countFrom, instance));

      return forEach ? this.eachKeys(instance.child(block.name), read(forEach, eachFrom, instance)) : undefined;
    });
  }

  private eachKeys(call: ModuleAddress, values: Map<string, Value> | undefined): InstanceKey[] | typeof LATER {
    if (values === undefined) return LATER;

    this.values.set(call.toString(), values);
    return [...values.keys()];
  }

  /** The graph runs a module's call before anything in it, so its instances already exist. */
  of(module: ModuleAddress): ModuleAddress[] {
    if (module.isRoot()) return [module];

    const instances = this.instances.get(module.toString());
    if (instances === undefined) throw new Error(`the instances of ${module} are asked for before its call is run, which is a bug`);

    return instances;
  }

  /** `call` is the call in one caller instance, as `module.a[1].module.b`. */
  private setKeys(call: ModuleAddress, keys: InstanceKey[]): void {
    this.keys.set(call.toString(), keys);
    this.keySets.set(call.toString(), new Set(keys));
  }

  keysOf(call: ModuleAddress): InstanceKey[] | undefined {
    return this.keys.get(call.toString());
  }

  /** False until count or for_each is read. */
  hasKey(call: ModuleAddress, key: InstanceKey): boolean {
    return this.keySets.get(call.toString())?.has(key) === true;
  }

  eachValue(call: ModuleAddress, key: string): Value | undefined {
    return this.values.get(call.toString())?.get(key);
  }
}
