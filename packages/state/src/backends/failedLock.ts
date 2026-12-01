import { forceUnlockWith, LockInfo } from '../lockInfo';

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** For a lock this run may have taken all the same, which no run would release. `place` is what may hold it. */
export function mayHold(failure: unknown, place: string, id: string, workspace: string, cause: unknown = failure): Error {
  return new Error(`${messageOf(failure)}. ${place} may hold lock ${id} all the same; if it does, ${forceUnlockWith(id, workspace)}`, { cause });
}

/** Releases the lock with the id it is made for, and throws what `other` gives where another is held. */
type Release = (other: (holder: LockInfo | undefined) => Error) => Promise<unknown>;

/** What to throw where taking a lock failed, once the lock is released where it was taken all the same. */
export async function releasedLock(failure: unknown, release: Release, place: string, id: string, workspace: string): Promise<unknown> {
  const notOurs = new Error('another run holds the lock');
  try {
    await release(() => notOurs);
  } catch (error) {
    if (error !== notOurs) return mayHold(failure, place, id, workspace, new AggregateError([failure, error], 'the lock failed, and so did its release'));
  }

  return failure;
}
