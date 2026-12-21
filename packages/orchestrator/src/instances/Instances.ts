import { InstanceKey } from '@clay/core';

import { indexesOf } from './count';
import { BlockInKey, NodeKey } from '../keys';
import { Value } from '../values/Value';

export type Repetition = 'count' | 'for_each';

export function repetitionOfKey(key: InstanceKey | undefined): Repetition | undefined {
  if (key === undefined) return undefined;

  return typeof key === 'number' ? 'count' : 'for_each';
}

/** How a block repeats, by its node; the keys its count or for_each gives and for_each's value at each key, by the block in one module instance. */
export class KeyedBlocks {
  private readonly repetitions = new Map<NodeKey, Repetition>();
  private readonly keys = new Map<BlockInKey, InstanceKey[]>();
  /** The keys again, so a key is looked up without walking every instance. */
  private readonly keySets = new Map<BlockInKey, Set<InstanceKey>>();
  private readonly values = new Map<BlockInKey, Map<string, Value>>();

  declare(block: NodeKey, repetition: Repetition): void {
    this.repetitions.set(block, repetition);
  }

  repetitionOf(block: NodeKey): Repetition | undefined {
    return this.repetitions.get(block);
  }

  setKeys(block: BlockInKey, keys: InstanceKey[]): void {
    this.keys.set(block, keys);
    this.keySets.set(block, new Set(keys));
  }

  setValues(block: BlockInKey, values: Map<string, Value>): void {
    this.values.set(block, values);
  }

  /** False until count or for_each is read. */
  hasKey(block: BlockInKey, key: InstanceKey): boolean {
    return this.keySets.get(block)?.has(key) === true;
  }

  /** Undefined until count or for_each is read. */
  keysOf(block: BlockInKey): InstanceKey[] | undefined {
    return this.keys.get(block);
  }

  /** Both plan and apply read for_each before any instance reads `each.value`. */
  eachValue(block: BlockInKey, key: string): Value | undefined {
    return this.values.get(block)?.get(key);
  }
}

/** Keyed by a block in one module instance, since each module instance reads its own count or for_each. */
export class Instances extends KeyedBlocks {
  setCount(block: BlockInKey, count: number): void {
    this.setKeys(block, indexesOf(count));
  }

  setEach(block: BlockInKey, values: Map<string, Value>): void {
    this.setKeys(block, [...values.keys()]);
    this.setValues(block, values);
  }
}
