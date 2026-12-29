import { Address, emptyState } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { ScopeManager } from '../../src/config/ScopeManager';
import { ReferenceResolver } from '../../src/expressions/ReferenceResolver';
import { UnresolvedReferenceError } from '../../src/expressions/UnresolvedReferenceError';
import { Instances } from '../../src/instances/Instances';
import { ModuleInstances } from '../../src/instances/ModuleInstances';
import { resourceBlockIn } from '../../src/keys';
import { Versions } from '../../src/values/Versions';
import { BlockReader, Walk } from '../../src/walk/BlockReader';
import { ref, resourceBlock } from '../ast';

const block = { ...resourceBlock('rec', 'b'), count: ref('rec', 'a', 'size') };
const at = Address.parse('rec.b');

/** The keys a `walk` gives `rec.b`, whose count reads a value that is not there yet. */
function keysIn(walk: Walk) {
  const resolver: Pick<ReferenceResolver, 'resolveValue'> = {
    resolveValue: () => {
      throw new UnresolvedReferenceError('rec.a is not made');
    },
  };
  const instances = new Instances();
  new BlockReader(new ScopeManager(new Versions()), resolver as ReferenceResolver, instances, new ModuleInstances()).setKeys(walk, resourceBlockIn(at), block, at, emptyState());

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
