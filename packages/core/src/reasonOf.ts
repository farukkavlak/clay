import { inspect } from 'node:util';

/** Reading what code from outside Clay threw may run more of that code, so it may throw anything again. */
export function readable(read: () => unknown): string {
  try {
    const text = read();
    return typeof text === 'string' ? text : inspect(text);
  } catch {
    return 'an error that cannot be read';
  }
}

function ownReason(error: unknown): unknown {
  if (!(error instanceof Error)) return error;

  // Read once, as each read may give another text.
  const message: unknown = error.message;
  return typeof message === 'string' && message !== '' ? message : error.name;
}

function errorsIn(error: unknown): readonly unknown[] {
  try {
    const errors: unknown = error instanceof AggregateError ? error.errors : undefined;
    return Array.isArray(errors) ? [...errors] : [];
  } catch {
    // What cannot be read is said to be so by its own reason.
    return [];
  }
}

/** What each error an aggregate error holds says, one level deep, as one may hold itself. Undefined where it holds none. */
export function heldReasons(error: unknown): string | undefined {
  const errors = errorsIn(error);
  return errors.length === 0 ? undefined : errors.map((each) => readable(() => ownReason(each))).join('; ');
}

/** What was thrown says; anything may be thrown by code from outside Clay. */
export function reasonOf(error: unknown): string {
  const held = heldReasons(error);
  if (held === undefined) return readable(() => ownReason(error));

  // An aggregate error with no message says only what it holds.
  const own = readable(() => (error as AggregateError).message);
  return own === '' ? held : `${own}: ${held}`;
}
