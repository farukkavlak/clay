import { describe, expect, it } from 'vitest';

import { wrongField } from '../src';

describe('wrongField', () => {
  const fields = {
    name: (value: unknown) => typeof value === 'string',
    count: (value: unknown) => value === undefined || typeof value === 'number',
  };

  it('names no field where each holds what its check takes', () => {
    expect(wrongField({ name: 'a', count: 1 }, fields)).toBeUndefined();
  });

  it('gives a check the field left out as undefined', () => {
    expect(wrongField({ name: 'a' }, fields)).toBeUndefined();
    expect(wrongField({ count: 1 }, fields)).toBe('name');
  });

  it('names the first field refused, in the order the checks are listed', () => {
    expect(wrongField({ name: 1, count: 'x' }, fields)).toBe('name');
    expect(wrongField({ name: 'a', count: 'x' }, fields)).toBe('count');
  });
});
