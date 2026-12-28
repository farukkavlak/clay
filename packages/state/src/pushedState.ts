import { ExpectedError, State } from '@clay/core';
import { isDeepStrictEqual } from 'node:util';

const holdsNothing = ({ resources, deposed }: State) => Object.keys(resources).length === 0 && deposed === undefined;

/**
 * Whether `pushed`, read from `file`, is still to be written over `held`; false where `held` has it already. Refused where it would drop
 * what is there: another state, or one written since. The same serial is taken, so a state pulled and changed by hand can be pushed back.
 */
export function isToWrite(pushed: State, held: State, file: string): boolean {
  if (pushed.lineage !== held.lineage) {
    if (holdsNothing(held)) return true;

    throw new ExpectedError(`${file} is another state than the one here, which it would replace`);
  }
  if (isDeepStrictEqual({ ...pushed, serial: held.serial }, held)) return false;
  if (pushed.serial < held.serial)
    throw new ExpectedError(`The state was written after ${file} was made: its serial is ${held.serial}, and the one in ${file} is ${pushed.serial}. Pushing it would undo that`);

  return true;
}
