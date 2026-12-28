import { ExactNumber, types, UNKNOWN } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { answerOf, fitsState, madeIn } from '../../src/providers/answer';

describe('the copy of what a provider answers', () => {
  it('holds what the answer held, whatever its names and values', () => {
    const answer = JSON.parse('{ "__proto__": { "a": [1, null] }, "b": "x" }') as Record<string, unknown>;

    const { values, unheld } = answerOf('echo', 'returned', { ...answer, number: ExactNumber.parse('5'), later: UNKNOWN });

    expect(Object.entries(values)).toEqual([
      ['__proto__', { a: [1, null] }],
      ['b', 'x'],
      ['number', ExactNumber.parse('5')],
      ['later', UNKNOWN],
    ]);
    expect([...unheld]).toEqual([]);
  });

  it('does not change where the provider changes its own object after', () => {
    const given = { list: [{ a: 'x' }] };

    const { values } = answerOf('echo', 'returned', given);
    given.list[0].a = 'y';
    given.list.push({ a: 'z' });

    expect(values).toEqual({ list: [{ a: 'x' }] });
  });

  it('reads each part once', () => {
    let reads = 0;
    const part = () => {
      reads += 1;
      return `read ${reads}`;
    };
    const given = { in: Object.defineProperty({}, 'part', { enumerable: true, get: part }) };

    expect(answerOf('echo', 'returned', given).values).toEqual({ in: { part: 'read 1' } });
    expect(reads).toBe(1);
  });

  it('leaves out a list with an item whose reading throws, and keeps the rest', () => {
    const list = Object.defineProperty(['x'], 0, {
      enumerable: true,
      get: () => {
        throw new TypeError('x is undefined');
      },
    });

    expect(answerOf('echo', 'returned', { list, other: 'x' })).toEqual({ values: { other: 'x' }, unheld: new Map([['list', 'cannot be read']]) });
  });

  it('says what went wrong before an answer that is no object', () => {
    const failure = new Error('no luck');

    expect(() => answerOf('echo', 'reported it made', null, failure)).toThrow(
      expect.objectContaining({ message: 'echo reported it made no object, which is a bug in the provider', cause: failure })
    );
  });
});

describe('what is told of an object from an answer that is none', () => {
  it.each([
    ['a list', ['x']],
    ['a text', 'x'],
  ])('is nothing for %s, though it has a length as the schema does', (_, given) => {
    expect(() => madeIn('echo', 'returned', { length: { type: types.number } }, given)).toThrow('echo returned no object, which is a bug in the provider');
  });
});

describe('what a state file can hold', () => {
  it.each([
    ['a BigInt in a list', [10n], false],
    ['a BigInt in a map', { a: 10n }, false],
    ['a function', () => 1, false],
    ['a value not known', [UNKNOWN], false],
    ['a part left unset', { a: undefined }, true],
    ['a number with no end', Number.POSITIVE_INFINITY, false],
    ['a number', 5, true],
    ['an exact number', ExactNumber.parse('5'), true],
    ['texts, flags and nulls', [{ a: 'x', b: true, c: null }], true],
  ])('is said of %s', (_, value, fits) => {
    expect(fitsState(value)).toBe(fits);
  });
});
