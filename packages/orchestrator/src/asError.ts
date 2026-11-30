import { inspect } from 'node:util';

function readable(thrown: unknown): Error {
  if (!(thrown instanceof Error)) return new Error(typeof thrown === 'string' ? thrown : inspect(thrown));
  if (typeof thrown.message !== 'string') throw new TypeError('the message is no text');

  return thrown;
}

export function asError(thrown: unknown): Error {
  try {
    return readable(thrown);
  } catch (error) {
    // Reading what a provider threw may run its own code, so it may throw anything again.
    return new Error('an error that cannot be read', { cause: error });
  }
}
