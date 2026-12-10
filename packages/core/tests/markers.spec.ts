import { describe, expect, it } from 'vitest';

import { EVERY_ITEM, EXACT, MAYBE, SOMEWHERE, stepsOf } from '../src';

describe('the steps to the part a path is about', () => {
  it.each([
    ['a path that may be so', ['tags', MAYBE], ['tags']],
    ['a path that is so somewhere', ['tags', SOMEWHERE], ['tags']],
    ['a path to an exact key', ['tags', 'a', EXACT], ['tags', 'a']],
    ['a path that says the whole value may be so', [MAYBE], []],
    ['a path that ends under every item', ['items', EVERY_ITEM], ['items', EVERY_ITEM]],
    ['a path that ends at a key spelled like a marker', ['tags', '-3'], ['tags', '-3']],
    ['a path with no marker', ['tags', 'a'], ['tags', 'a']],
    ['the whole value', [], []],
  ])('are all of %s but its marker', (_, path, steps) => {
    expect(stepsOf(path)).toEqual(steps);
  });
});
