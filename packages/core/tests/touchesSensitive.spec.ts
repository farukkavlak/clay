import { describe, expect, it } from 'vitest';

import { EVERY_ITEM, EXACT, MAYBE, SOMEWHERE, touchesSensitive } from '../src';

describe('touchesSensitive', () => {
  const marks = [
    ['triggers', 'token'],
    ['list', 1],
    ['whole', 'inner'],
  ];

  it.each([
    ['a marked part', ['triggers', 'token']],
    ['a part inside a marked part', ['list', 1, 'deeper']],
    ['a value holding a marked part', ['triggers']],
    ['an index spelled as text', ['list', '1']],
  ])('takes %s', (_, at) => {
    expect(touchesSensitive(marks, at)).toBe(true);
  });

  it.each([
    ['a sibling of a marked part', ['triggers', 'name']],
    ['another index', ['list', 0]],
    ['a name nothing marks', ['plain']],
  ])('leaves out %s', (_, at) => {
    expect(touchesSensitive(marks, at)).toBe(false);
  });

  it('takes every path of a value marked as a whole', () => {
    expect(touchesSensitive([[]], ['anything', 2])).toBe(true);
  });

  it('takes no path when nothing is marked', () => {
    expect(touchesSensitive([], ['triggers'])).toBe(false);
  });

  it.each([
    ['an item', ['items', 3]],
    ['a value of a map', ['items', 'key']],
    ['a part of an item', ['items', 0, 'deeper']],
  ])('takes %s where every item is marked', (_, at) => {
    expect(touchesSensitive([['items', EVERY_ITEM]], at)).toBe(true);
  });

  it('leaves out what is beside the items that are all marked', () => {
    expect(touchesSensitive([['items', EVERY_ITEM]], ['other', 0])).toBe(false);
  });

  it.each([
    ['a part inside one that may be', [['token', MAYBE]], ['token', 'deeper']],
    ['any part of a value that may be sensitive as a whole', [[MAYBE]], ['anything', 2]],
  ])('takes %s', (_, marks, at) => {
    expect(touchesSensitive(marks, at)).toBe(true);
  });

  it.each([
    ['reaches the value itself', ['token'], true],
    ['leaves out a part of it the plan names, since what is sensitive lies in a part not known yet', ['token', 'deeper'], false],
  ])('%s', (_, at, touched) => {
    expect(touchesSensitive([['token', SOMEWHERE]], at)).toBe(touched);
  });

  it.each([
    ['leaves out an exact key, which a mark that may be so under every item does not reach', ['c'], false],
    ['takes another key beside it', ['a'], true],
  ])('%s', (_, at, touched) => {
    expect(
      touchesSensitive(
        [
          [EVERY_ITEM, MAYBE],
          ['c', EXACT],
        ],
        at
      )
    ).toBe(touched);
  });

  it('takes nothing where a path only says a key is exact', () => {
    expect(touchesSensitive([['c', EXACT]], [])).toBe(false);
  });
});
