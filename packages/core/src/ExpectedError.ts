import { NestingError, NoAnswer, NumberError } from '@clay/provider';

import { reasonOf } from './reasonOf';

/** What Clay expects to go wrong: a mistake in what it was given, or a failure of what it asked. Any other error is a bug in Clay. */
export class ExpectedError extends Error {}

/** What code from outside Clay threw, which may be anything. */
export class OutsideError extends ExpectedError {
  constructor(readonly thrown: unknown) {
    super(reasonOf(thrown), { cause: thrown });
  }
}

/** Node's own error where the system refused a call, as for a file that may not be read. */
const isSystemError = (error: unknown) => error instanceof Error && 'syscall' in error && typeof error.syscall === 'string';

/** The classes of the provider kit's package, which knows none of this one. */
const OF_KIT = [NestingError, NoAnswer, NumberError];

/** Whether an error is no bug in Clay. */
export const isExpected = (error: unknown): error is Error => error instanceof ExpectedError || OF_KIT.some((expected) => error instanceof expected) || isSystemError(error);

/** Holds one call of code from outside Clay, and nothing of Clay's own, whose bugs would be taken for its. */
export async function askOutside<T>(ask: () => Promise<T> | T): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    throw new OutsideError(error);
  }
}

/** As `askOutside`, for a call that gives its answer at once. */
export function askOutsideNow<T>(ask: () => T): T {
  try {
    return ask();
  } catch (error) {
    throw new OutsideError(error);
  }
}
