import { LockNotReleased, StateManager } from '@clay/state';

import { failedInBackground, finishing, reportLockLeft } from './interruptible';
import { unlessStuck } from './unlessStuck';

async function thenReleased(manager: StateManager, work: () => Promise<number>): Promise<number> {
  let code: number;
  try {
    code = await unlessStuck(work);
  } catch (error) {
    return await manager.unlockAfter(error);
  }

  try {
    await manager.unlock();
    return code;
  } catch (error) {
    if (!(error instanceof LockNotReleased)) throw error;

    reportLockLeft(error);
    return code === 0 ? 1 : code;
  }
}

/**
 * Runs `work`, which takes the lock of `manager`, and releases the lock however it ends. A lock left after work that finished is reported
 * after what the work printed, not in place of it, and the command exits 1, as it does after a background error. Returns the exit code.
 */
export async function releasedAfter(manager: StateManager, work: () => Promise<number>): Promise<number> {
  const code = await finishing(() => thenReleased(manager, work));
  return code === 0 && failedInBackground() ? 1 : code;
}
