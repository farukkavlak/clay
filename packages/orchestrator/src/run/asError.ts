import { OutsideError } from '@clay/core';

/** Reading what a state backend threw may run its own code, so it may throw anything again. */
function isReadable(thrown: unknown): thrown is Error {
  try {
    return thrown instanceof Error && typeof thrown.message === 'string';
  } catch {
    return false;
  }
}

export function asError(thrown: unknown): Error {
  return isReadable(thrown) ? thrown : new OutsideError(thrown);
}
