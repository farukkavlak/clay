import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';

import { asError } from '../src/asError';

describe('asError', () => {
  it('gives an error as it is', () => {
    const error = new Error('refused');

    expect(asError(error)).toBe(error);
  });

  it.each([
    ['text', 'refused', 'refused'],
    ['another value', { code: 5 }, '{ code: 5 }'],
    ['an error with a message that is no text', Object.assign(new Error('x'), { message: 5 }), 'an error that cannot be read'],
    [
      'an error whose message cannot be read',
      Object.defineProperty(new Error('x'), 'message', {
        get() {
          throw new Error('y');
        },
      }),
      'an error that cannot be read',
    ],
    [
      'a value that cannot be shown',
      {
        [inspect.custom]() {
          throw new Error('y');
        },
      },
      'an error that cannot be read',
    ],
  ])('makes an error of %s', (_title, thrown, message) => {
    expect(asError(thrown).message).toBe(message);
  });
});
