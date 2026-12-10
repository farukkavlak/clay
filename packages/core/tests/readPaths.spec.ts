import { describe, expect, it } from 'vitest';

import { EVERY_ITEM, EXACT, isAttributePaths, isSensitivePaths, MAYBE, SOMEWHERE } from '../src';

describe('paths read from a file', () => {
  it.each([
    [
      'keys and places',
      [
        ['tags', 'a'],
        ['items', 0],
      ],
    ],
    ['the whole value', [[]]],
  ])('take %s', (_, paths) => {
    expect(isAttributePaths(paths)).toBe(true);
    expect(isSensitivePaths(paths)).toBe(true);
  });

  it.each([
    ['a place before the first', [['items', -5]]],
    ['a place that is not whole', [['items', 1.5]]],
    ['a step that is neither key nor place', [['items', true]]],
    ['a path that is not a list', ['items']],
  ])('refuse %s', (_, paths) => {
    expect(isAttributePaths(paths)).toBe(false);
    expect(isSensitivePaths(paths)).toBe(false);
  });

  it.each([
    ['every item', [EVERY_ITEM, 'a']],
    ['somewhere', ['a', SOMEWHERE]],
    ['maybe', ['a', MAYBE]],
    ['exact', ['a', EXACT]],
  ])('take a mark with %s where it stands, and no plain path with it', (_, path) => {
    expect(isSensitivePaths([path])).toBe(true);
    expect(isAttributePaths([path])).toBe(false);
  });

  it.each([
    ['somewhere', [SOMEWHERE, 'a']],
    ['maybe', [MAYBE, 'a']],
    ['exact', ['a', EXACT, 'b']],
  ])('refuse a mark with %s before its last step, where it would mark nothing', (_, path) => {
    expect(isSensitivePaths([path])).toBe(false);
  });

  it.each([
    ['every item', ['a', EVERY_ITEM, EXACT]],
    ['nothing', [EXACT]],
  ])('refuse an exact mark after %s, where it names no key or place', (_, path) => {
    expect(isSensitivePaths([path])).toBe(false);
  });
});
