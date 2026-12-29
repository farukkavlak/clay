import { describe, expect, it } from 'vitest';

import { growth, LINEAR, repeated } from '../../../tests/growth';
import { ExactNumber, NumberError } from '../src/ExactNumber';

/** Milliseconds refusing a number with `size` zeros between two ones takes. */
function refusing(size: number): number {
  const text = `1${'0'.repeat(size)}1`;
  const started = performance.now();
  expect(() => ExactNumber.parse(text)).toThrow(NumberError);
  return performance.now() - started;
}

describe('a number too long to take', () => {
  it('is refused in time that grows with its zeros', async () => {
    expect(await growth(5000, repeated(refusing, 50), 3)).toBeLessThan(LINEAR);
  });
});
