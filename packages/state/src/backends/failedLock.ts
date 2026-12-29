import { reasonOf } from '@clay/core';

import { forceUnlockWith, LockInfo, LockMayBeLeft } from '../lockInfo';

/** For a lock this run may have taken all the same, which no run would release. `place` is what may hold it, and `after` what failed since. */
export function mayHold(failure: unknown, place: string, id: string, workspace: string, after: readonly unknown[] = []): Error {
  return new LockMayBeLeft(`${reasonOf(failure)}. ${place} may hold lock ${id} all the same; if it does, ${forceUnlockWith(id, workspace)}`, [failure, ...after]);
}

/** Releases the lock with the id it is made for, and throws what `other` gives where another is held. */
type Release = (other: (holder: LockInfo | undefined) => Error) => Promise<unknown>;

/** What to throw where taking a lock failed, once the lock is released where it was taken all the same. */
export async function releasedLock(failure: unknown, release: Release, place: string, id: string, workspace: string): Promise<unknown> {
  const notOurs = new Error('another run holds the lock');
  try {
    await release(() => notOurs);
  } catch (error) {
    if (error !== notOurs) return mayHold(failure, place, id, workspace, [error]);
  }

  return failure;
}
