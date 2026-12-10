import { reasonOf } from '@clay/core';

/** Reading what a provider threw may run its own code, so it may throw anything again. */
function isReadable(thrown: unknown): thrown is Error {
  try {
    return thrown instanceof Error && typeof thrown.message === 'string';
  } catch {
    return false;
  }
}

export function asError(thrown: unknown): Error {
  return isReadable(thrown) ? thrown : new Error(reasonOf(thrown), { cause: thrown });
}
