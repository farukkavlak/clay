import { InstanceKey } from '@clay/core';

import { indexesOf } from './count';
import { Value } from '../values/Value';

export type Repetition = 'count' | 'for_each';

export function repetitionOfKey(key: InstanceKey | undefined): Repetition | undefined {
  if (key === undefined) return undefined;

  return typeof key === 'number' ? 'count' : 'for_each';
}

/** By a block's text: how it repeats, the keys its count or for_each gives, and for_each's value at each key. */
export class KeyedBlocks {
  private readonly repetitions = new Map<string, Repetition>();
  private readonly keys = new Map<string, InstanceKey[]>();
  /** The keys again, so a key is looked up without walking every instance. */
  private readonly keySets = new Map<string, Set<InstanceKey>>();
  private readonly values = new Map<string, Map<string, Value>>();

  declare(block: string, repetition: Repetition): void {
    this.repetitions.set(block, repetition);
  }

  repetitionOf(block: string): Repetition | undefined {
    return this.repetitions.get(block);
  }

  setKeys(block: string, keys: InstanceKey[]): void {
    this.keys.set(block, keys);
    this.keySets.set(block, new Set(keys));
  }

  setValues(block: string, values: Map<string, Value>): void {
    this.values.set(block, values);
  }

  /** False until count or for_each is read. */
  hasKey(block: string, key: InstanceKey): boolean {
    return this.keySets.get(block)?.has(key) === true;
  }

  /** Undefined until count or for_each is read. */
  keysOf(block: string): InstanceKey[] | undefined {
    return this.keys.get(block);
  }

  /** Both plan and apply read for_each before any instance reads `each.value`. */
  eachValue(block: string, key: string): Value | undefined {
    return this.values.get(block)?.get(key);
  }
}

/** Keyed by a block in one module instance, since each module instance reads its own count or for_each. */
export class Instances extends KeyedBlocks {
  setCount(block: string, count: number): void {
    this.setKeys(block, indexesOf(count));
  }

  setEach(block: string, values: Map<string, Value>): void {
    this.setKeys(block, [...values.keys()]);
    this.setValues(block, values);
  }
}
