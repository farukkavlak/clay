import { describe, expect, it } from 'vitest';

import { kit, UNKNOWN } from '../src';

describe('kit', () => {
  it('finds an unknown value nested in another', () => {
    expect(kit.containsUnknown({ a: [kit.UNKNOWN] })).toBe(true);
    expect(kit.containsUnknown({ a: [Symbol('unknown')] })).toBe(false);
  });

  it('names the error a number out of form is refused with', () => {
    let error: unknown;
    try {
      kit.ExactNumber.parse('x');
    } catch (error_) {
      error = error_;
    }

    expect(error).toBeInstanceOf(kit.NumberError);
  });

  it('is the same for every provider, so none can change a member', () => {
    expect(() => Object.assign(kit, { UNKNOWN: Symbol('another') })).toThrow(TypeError);
    expect(kit.UNKNOWN).toBe(UNKNOWN);
  });
});
