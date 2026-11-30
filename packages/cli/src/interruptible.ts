import { StateManager } from '@clay/state';
import { styleText } from 'node:util';

import { messageOf } from './printable';

/** The exit code of a process stopped by SIGINT: 128 plus the signal's number. */
export const INTERRUPTED = 130;

/** The last one answers Ctrl-C, so work inside other work is stopped its own way. */
const listeners: (() => void)[] = [];

/** What to say before the exit the next Ctrl-C was promised to bring, whichever work it comes in. */
let promised: string | undefined;

function exitNow(message: string): never {
  console.error(styleText('red', `Interrupted again. Exiting now: ${message}`));
  process.exit(INTERRUPTED);
}

function tell(doing: string, left: string): void {
  console.error(styleText('yellow', `\nInterrupt received. ${doing} Ctrl-C again exits at once.`));
  promised = left;
}

/** Runs `work`, with `onInterrupt` called on the first Ctrl-C until it ends or work inside it answers in its place. */
async function answering<T>(onInterrupt: () => void, work: () => Promise<T>): Promise<T> {
  const listener = () => {
    if (listeners.at(-1) !== listener) return;
    if (promised !== undefined) exitNow(promised);

    onInterrupt();
  };

  listeners.push(listener);
  process.on('SIGINT', listener);
  try {
    return await work();
  } finally {
    process.off('SIGINT', listener);
    // Not always the last: stopped work goes on, and ends while its release answers.
    listeners.splice(listeners.indexOf(listener), 1);
    if (listeners.length === 0) promised = undefined;
  }
}

const MAY_MISS = 'what was running may be missing from the state, and the lock may be left.';

/** For all a command does from before it takes the lock until it has released it, where nothing inside stops its own way. */
export function finishing<T>(work: () => Promise<T>): Promise<T> {
  return answering(() => tell('Finishing what was started and releasing the lock.', MAY_MISS), work);
}

/** Work that stops between actions: the first Ctrl-C aborts the signal, and the second exits at once. */
export function interruptible<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const onInterrupt = () => {
    tell('Starting nothing new and waiting for what runs.', MAY_MISS);
    controller.abort();
  };
  return answering(onInterrupt, () => work(controller.signal));
}

const tellReleasing = () => tell('Making sure no lock is left.', 'the lock may be left.');

export function reportLockLeft(error: unknown): void {
  console.error(styleText('red', 'The lock could not be released:'), messageOf(error));
}

/** The process exits before it settles. */
const untilExit = () => new Promise<never>(() => {});

/** The process exits once the locks are released. */
async function stop(managers: readonly StateManager[]): Promise<void> {
  console.error(styleText('yellow', '\nInterrupted. Nothing was written.'));
  // Every error is reported and none rethrown: in a signal handler a rethrow is an unhandled rejection, and the process exits either way.
  const released = await answering(tellReleasing, () => Promise.allSettled(managers.map((manager) => manager.stop())));
  for (const result of released) if (result.status === 'rejected') reportLockLeft(result.reason);
  process.exit(INTERRUPTED);
}

/**
 * For work that writes no state, as a plan: Ctrl-C releases the locks `managers` hold and exits, with nothing else to wait for. The work
 * goes on while the release is under way, and what it gives then is not used. Not started at all where a Ctrl-C came before it.
 */
export async function stoppedAtOnce<T>(managers: readonly StateManager[], work: () => Promise<T>): Promise<T> {
  let interrupted = false;
  const onInterrupt = () => {
    interrupted = true;
    void stop(managers);
  };
  if (promised !== undefined) {
    await stop(managers);
    return await untilExit();
  }

  try {
    const value = await answering(onInterrupt, work);
    return interrupted ? await untilExit() : value;
  } catch (error) {
    if (interrupted) return await untilExit();

    throw error;
  }
}
