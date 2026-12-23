import { Type, types } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { mapItems } from '../../src/values/itemTypes';

/** Each item as a list of what it was, so an item left as it was shows. */
const listed = (type: Type) => mapItems(type, (item) => types.list(item));

const stepsOf = (type: Type) => {
  const steps: (string | number)[] = [];
  mapItems(type, (item, step) => {
    steps.push(step);
    return item;
  });
  return steps;
};

describe('mapItems', () => {
  it.each([
    ['a tuple', types.tuple([types.string, types.bool]), types.tuple([types.list(types.string), types.list(types.bool)])],
    ['an object', types.object({ a: types.string, b: types.bool }), types.object({ a: types.list(types.string), b: types.list(types.bool) })],
    ['a list', types.list(types.string), types.list(types.list(types.string))],
    ['a set', types.set(types.string), types.set(types.list(types.string))],
    ['a map', types.map(types.string), types.map(types.list(types.string))],
  ])('changes each item of %s', (_, type, changed) => {
    expect(listed(type)).toEqual(changed);
  });

  it('gives back a type that holds no items itself, not a copy', () => {
    expect(listed(types.dynamic)).toBe(types.dynamic);
  });

  it('keeps the same names of an object optional', () => {
    expect(listed(types.object({ a: types.string, b: types.bool }, ['b']))).toEqual(types.object({ a: types.list(types.string), b: types.list(types.bool) }, ['b']));
  });

  it('gives the place of each item: an index, a name, or 0 for the one type of a collection', () => {
    expect(stepsOf(types.tuple([types.string, types.bool]))).toEqual([0, 1]);
    expect(stepsOf(types.object({ a: types.string, b: types.bool }))).toEqual(['a', 'b']);
    expect(stepsOf(types.map(types.string))).toEqual([0]);
  });
});
