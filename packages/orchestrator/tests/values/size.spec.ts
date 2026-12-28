import { ExactNumber, UNKNOWN } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { sizeOf } from '../../src/values/size';

/** As a state file holds it: each line with its indent, and its end. */
const written = (value: unknown) => JSON.stringify(value, undefined, 2).length;

const doubled = (first: unknown, times: number): unknown => Array.from({ length: times }).reduce((inner) => ({ a: inner, b: inner }), first);

describe('the size of a value', () => {
  it.each([
    ['a text', 'x'.repeat(1000)],
    ['a number', ExactNumber.parse('9'.repeat(1000))],
    ['a list of texts', Array.from({ length: 100 }, () => 'x'.repeat(20))],
    ['a map with long names', Object.fromEntries(Array.from({ length: 100 }, (_, at) => [`${at}`.padStart(100, 'x'), true]))],
    [
      'a list nested deep',
      Array.from({ length: 90 }).reduce<unknown>(
        (inner) => [inner],
        Array.from({ length: 100 }, () => 'x')
      ),
    ],
    ['a map held twice at each level', doubled('x', 12)],
  ])('is near what a state file takes for %s', (_, value) => {
    const share = sizeOf(value) / written(value);

    expect(share).toBeGreaterThan(0.6);
    expect(share).toBeLessThan(1.2);
  });

  it('is told of a value that stands for one too large to walk', () => {
    expect(sizeOf(doubled('x', 90))).toBeGreaterThan(2 ** 90);
  });

  it('is small for a value not known yet', () => {
    expect(sizeOf([UNKNOWN])).toBeLessThan(20);
  });
});
