import { ExactNumber, types, UNKNOWN } from '@clay/provider';
import { EVERY_ITEM, MAYBE, SOMEWHERE } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { child, described, inferred, isNotNull, neverNull, unknownValue, valueOf, withSensitive } from '../../src/values/Value';

describe('a value with its type', () => {
  it('has the type its shape gives it, where nothing names one: a list a tuple, a map an object', () => {
    expect(inferred({ a: ['x', ExactNumber.parse('1'), true] })).toEqual(types.object({ a: types.tuple([types.string, types.number, types.bool]) }));
  });

  it('has no type yet where it is not known, or null', () => {
    expect(inferred(UNKNOWN)).toEqual(types.dynamic);
    expect(inferred(null)).toEqual(types.dynamic);
  });

  it.each([
    ['an element of a list', valueOf(types.list(types.set(types.string)), [['a']]), 0, valueOf(types.set(types.string), ['a'])],
    ['an item of a tuple', valueOf(types.tuple([types.string, types.number]), ['a', ExactNumber.parse('1')]), 1, valueOf(types.number, ExactNumber.parse('1'))],
    ['an attribute of an object', valueOf(types.object({ a: types.bool }), { a: true }), 'a', valueOf(types.bool, true)],
    ['a value of a map', valueOf(types.map(types.string), { a: 'x' }), 'a', valueOf(types.string, 'x')],
    // A dynamic element names no type, so its data gives it one.
    ['an element of a dynamic list', valueOf(types.list(types.dynamic), [['a']]), 0, valueOf(types.tuple([types.string]), ['a'])],
    ['an element not known yet', valueOf(types.list(types.string), [UNKNOWN]), 0, valueOf(types.string, UNKNOWN)],
  ])('finds %s with the type its place names', (_, value, step, found) => {
    expect(child(value, step)).toEqual(found);
  });

  // `toString` is on every object, so only a key the map holds is found.
  it('finds nothing at a name the map does not hold', () => {
    expect(child(valueOf(types.map(types.string), {}), 'toString').data).toBeUndefined();
  });

  it('keeps the mark of a value it finds', () => {
    const map = withSensitive(valueOf(types.map(types.string), { a: 'x', b: 'y' }), [['b']]);

    expect(child(map, 'a').marks).toBeUndefined();
    expect(child(map, 'b').marks?.paths()).toEqual([[]]);
  });

  it.each([
    ['a tuple', valueOf(types.tuple([]), []), 'a tuple'],
    ['an object', valueOf(types.object({}), {}), 'an object'],
    ['a boolean', valueOf(types.bool, true), 'a boolean'],
    ['null of a type', valueOf(types.string, null), 'null'],
    ['a value not known yet of a type', valueOf(types.list(types.string), UNKNOWN), 'a list'],
    ['a value not known yet of no type', valueOf(types.dynamic, UNKNOWN), 'any value'],
  ])('describes %s', (_, value, words) => {
    expect(described(value)).toBe(words);
  });
});

describe('a value that is never null', () => {
  it.each([
    ['a known one', valueOf(types.string, 'x')],
    ['one not known yet that says so', neverNull(unknownValue())],
    ['one that says so, once its marks are taken off', withSensitive(neverNull(unknownValue()), [])],
    ['one that says so, once it is marked', withSensitive(neverNull(unknownValue()), [[]])],
    ['a known one that its mark leaves to the apply', withSensitive(valueOf(types.string, 'x'), [[MAYBE]])],
  ])('is %s', (_, value) => {
    expect(isNotNull(value)).toBe(true);
  });

  it.each([
    ['null', valueOf(types.string, null)],
    ['a null that its mark leaves to the apply', withSensitive(valueOf(types.string, null), [[MAYBE]])],
    ['one not known yet', unknownValue(types.string)],
    ['one not known yet that is sensitive as a whole', unknownValue(types.string, [[]])],
    ['one not known yet whose items, if any, are sensitive', unknownValue(types.dynamic, [[EVERY_ITEM]])],
    ['one not known yet with a part marked for certain', unknownValue(types.dynamic, [['a']])],
    ['one not known yet sensitive somewhere', unknownValue(types.dynamic, [[SOMEWHERE]])],
    ['a part of one not known yet that may be sensitive', child(unknownValue(types.object({ a: types.string }), [['a', MAYBE]]), 'a')],
    ['a part that is not there', child(valueOf(types.map(types.string), {}), 'a')],
    ['one not known yet with a part that may be sensitive', unknownValue(types.dynamic, [['a', MAYBE]])],
  ])('is not %s', (_, value) => {
    expect(isNotNull(value)).toBe(false);
  });
});
