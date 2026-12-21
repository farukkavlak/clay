import { ExactNumber, types } from '@clay/provider';
import { ModuleAddress } from '@clay/core';

import { ModuleInstances, ReadIn } from '../src/instances/ModuleInstances';
import { valueOf } from '../src/values/Value';
import { moduleBlock, str } from './ast';

/** A count the same in every instance of the caller or one for each, or the keys of a for_each. */
export type Repeat = { count: number | ((instance: ModuleAddress) => number) } | { forEach: string[] };

const readerOf =
  (repeat: Repeat): ReadIn =>
  (_, parse, instance) => {
    if ('forEach' in repeat) return parse(valueOf(types.set(types.string), repeat.forEach));
    const count = typeof repeat.count === 'number' ? repeat.count : repeat.count(instance);
    return parse(valueOf(types.number, ExactNumber.parse(String(count))));
  };

const readsNothing: ReadIn = () => {
  throw new Error('a call with no count or for_each has nothing to read');
};

/** Runs the call `name` in every instance of `caller`, with no count or for_each where `repeat` is left out. */
export function runCall(modules: ModuleInstances, caller: ModuleAddress, name: string, repeat?: Repeat): void {
  const block = moduleBlock(name, {});
  if (!repeat) {
    modules.expandCall(caller.module(), block, readsNothing);
    return;
  }

  modules.expandCall(caller.module(), { ...block, ...('forEach' in repeat ? { forEach: str('each') } : { count: str('count') }) }, readerOf(repeat));
}
