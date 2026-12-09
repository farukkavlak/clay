import { describe, expect, it } from 'vitest';

import { isAddress } from '../src';

describe('isAddress', () => {
  it.each([['local_file.a'], ['module.m[0].local_file.a["x"]']])('takes %s', (text) => {
    expect(isAddress(text)).toBe(true);
  });

  it.each([['local_file'], ['local_file.a[1.5]'], ['local_file.a["x"y]']])('refuses %s', (text) => {
    expect(isAddress(text)).toBe(false);
  });

  // Text that is no string is a bug in the caller, not a refusal.
  it('lets an error that is no refusal through', () => {
    expect(() => isAddress(null as unknown as string)).toThrow(TypeError);
  });
});
