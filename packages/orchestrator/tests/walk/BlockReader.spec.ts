import { Address, emptyState } from '@clay/core';
import { types, UNKNOWN } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { ScopeManager } from '../../src/config/ScopeManager';
import { ReferenceResolver } from '../../src/expressions/ReferenceResolver';
import { UnresolvedReferenceError } from '../../src/expressions/UnresolvedReferenceError';
import { Instances } from '../../src/instances/Instances';
import { ModuleInstances } from '../../src/instances/ModuleInstances';
import { resourceBlockIn } from '../../src/keys';
import { valueOf } from '../../src/values/Value';
import { Versions } from '../../src/values/Versions';
import { BlockReader, Walk } from '../../src/walk/BlockReader';
import { ref, resourceBlock, str } from '../ast';

const block = { ...resourceBlock('rec', 'b'), count: ref('rec', 'a', 'size') };
const at = Address.parse('rec.b');

/** Reads each value as `resolveValue` gives it. */
const readerOf = (resolveValue: ReferenceResolver['resolveValue'], instances = new Instances()) => {
  const resolver: Pick<ReferenceResolver, 'resolveValue'> = { resolveValue };
  return new BlockReader(new ScopeManager(new Versions()), resolver as ReferenceResolver, instances, new ModuleInstances());
};

/** The keys a `walk` gives `rec.b`, whose count reads a value that is not there yet. */
function keysIn(walk: Walk) {
  const instances = new Instances();
  const reader = readerOf(() => {
    throw new UnresolvedReferenceError('rec.a is not made');
  }, instances);
  reader.setKeys(walk, resourceBlockIn(at), block, at, emptyState());

  return instances.keysOf(resourceBlockIn(at));
}

describe('a count that reads a value not known yet', () => {
  it('is left for later by a check', () => {
    expect(keysIn('check')).toBeUndefined();
  });

  it('is refused by a plan, which has to name each instance', () => {
    expect(() => keysIn('plan')).toThrow('count must be known when planning');
  });

  it('is refused by an apply with what is missing, as nothing comes after it', () => {
    expect(() => keysIn('apply')).toThrow(expect.objectContaining({ message: 'rec.a is not made', block: 'resource "rec" "b"', position: block.count.position }));
  });
});

describe('a value with a part not known yet', () => {
  const value = valueOf(types.object({ tags: types.tuple([types.string, types.string]) }), { tags: ['a', UNKNOWN] });
  const read = (walk: Walk, given = value) => readerOf(() => given).resolve(walk, str('v'), emptyState(), at);

  it.each<Walk>(['check', 'plan'])('is kept as it is by a %s', (walk) => {
    expect(read(walk)).toBe(value);
  });

  it('is refused by an apply as a bug that names the part, since an apply knows every value it reads', () => {
    expect(() => read('apply')).toThrow(new Error('the value["tags"][1] is still not known at the apply, which is a bug'));
  });

  it('is refused by an apply where the whole value is not known', () => {
    expect(() => read('apply', valueOf(types.string, UNKNOWN))).toThrow(new Error('the value is still not known at the apply, which is a bug'));
  });
});
