import { ExactNumber, types, UNKNOWN } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { answerOf, fitsState, madeIn } from '../../src/providers/answer';

const megabytes = (count: number) => 'x'.repeat(count * 1024 * 1024);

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

  /** Small, though it stands for a map of 2 ** 40 texts. */
  const doubled = Array.from({ length: 40 }).reduce<unknown>((inner) => ({ a: inner, b: inner }), 'x');
  const [half, digits] = [megabytes(32), ExactNumber.parse('9'.repeat(1000))];

  it.each([
    ['a small map that stands for one too large to walk', doubled],
    ['one text many times over', Array.from({ length: 7 }, () => megabytes(10))],
    ['one name many times over', Array.from({ length: 7 }, () => ({ [megabytes(10)]: 1 }))],
    ['one long number many times over', Array.from({ length: 70_000 }, () => digits)],
    [
      'short items so deep that their indents take the room',
      Array.from({ length: 90 }).reduce<unknown>(
        (inner) => [inner],
        Array.from({ length: 400_000 }, () => 1)
      ),
    ],
    ['a list with more items than are read', Object.assign([], { length: 4_000_000_000 })],
  ])('leaves out %s, and keeps the rest', (_, large) => {
    expect(answerOf('echo', 'returned', { before: 'x', large, after: 'x' })).toEqual({
      values: { before: 'x', after: 'x' },
      unheld: new Map([['large', 'is larger than 64 MB']]),
    });
  });

  it('is held to one size for all its attributes', () => {
    const { values, unheld } = answerOf('echo', 'returned', { first: half, second: half, small: 'x' });

    expect(Object.keys(values)).toEqual(['first', 'small']);
    expect([...unheld]).toEqual([['second', 'is larger than 64 MB']]);
  });

  it('holds a large list, as of a million texts', () => {
    const items = Array.from({ length: 1_000_000 }, (_, at) => `item ${at}`);

    expect([...answerOf('echo', 'returned', { items }).unheld]).toEqual([]);
  });

  it('says what went wrong before an answer that is no object', () => {
    const failure = new Error('no luck');

    expect(() => answerOf('echo', 'reported it made', null, failure)).toThrow(
      expect.objectContaining({ message: 'echo reported it made no object, which is a bug in the provider', cause: failure })
    );
  });
});

describe('what is told of an object from an answer that is none', () => {
  it('is held to one size for all its attributes', () => {
    class Server {
      readonly id = 'i-1';
      readonly first = megabytes(32);
      readonly second = this.first;
    }
    const text = { type: types.string };

    const { answer } = madeIn('echo', 'returned', { first: text, second: text, id: text }, new Server());

    expect(Object.keys(answer.values)).toEqual(['first', 'id']);
    expect([...answer.unheld]).toEqual([['second', 'is larger than 64 MB']]);
  });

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
