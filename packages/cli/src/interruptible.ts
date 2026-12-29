import { StateManager } from '@clay/state';
import os from 'node:os';
import { styleText } from 'node:util';

import { describeLockLeft, LOCK_LEFT } from './describeError';
import { exit } from './exit';
import { printable, stackOf } from './printable';

type Signal = NodeJS.Signals;

const SIGNALS: readonly Signal[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** What stops a command, as it is told. */
interface Cause {
  received: string;
  /** How the next Ctrl-C is named. */
  ctrlC: string;
  stopped: string;
  code: number;
}

type Answer = (cause: Cause) => void;

/** npm passes on the Ctrl-C the terminal already sent to the whole group, so one press comes twice. */
const ONE_SIGNAL_MS = 500;

/** The last one answers what stops the command, so work inside other work is stopped its own way. */
const answers: Answer[] = [];

/** What to say before the exit the next Ctrl-C was promised to bring, whichever work it comes in. */
let promised: { by: Cause; left: string } | undefined;

/** When each signal was last counted. */
const counted = new Map<Signal, number>();

/** The exit code of a process a signal stopped. */
const exitCodeOf = (signal: Signal) => 128 + os.constants.signals[signal];

function causeOf(signal: Signal): Cause {
  const [received, ctrlC] = signal === 'SIGINT' ? ['Interrupt received.', 'Ctrl-C again'] : [`${signal} received.`, 'Ctrl-C'];
  return { received, ctrlC, stopped: 'Interrupted.', code: exitCodeOf(signal) };
}

const BACKGROUND: Cause = { received: 'Stopping.', ctrlC: 'Ctrl-C', stopped: 'Stopped.', code: 1 };

/** What background errors said, each told once, since a timer may throw again and again. */
const told = new Set<string>();

function exitNow(left: string): never {
  console.error(styleText('red', `Interrupted. Exiting now: ${left}`));
  exit(exitCodeOf('SIGINT'));
}

function tell(cause: Cause, doing: string, left: string): void {
  console.error(styleText('yellow', `\n${cause.received} ${doing} ${cause.ctrlC} exits at once.`));
  promised = { by: cause, left };
}

function onSignal(signal: Signal): void {
  const now = performance.now();
  if (now - (counted.get(signal) ?? -Infinity) < ONE_SIGNAL_MS) return;

  counted.set(signal, now);
  if (promised === undefined) answers.at(-1)?.(causeOf(signal));
  // What sends the others kills a slow process later, and the work may end before that.
  else if (signal === 'SIGINT') exitNow(promised.left);
}

/** An error in code no call awaits, as a timer a provider package set: the command stops as on a signal, and exits 1. */
export function onBackgroundError(error: unknown): void {
  // With its stack, as no call of Clay's says where it comes from.
  const said = printable(stackOf(error));
  if (!told.has(said)) console.error(styleText('red', 'Error outside any call Clay waits for:'), said);
  told.add(said);

  if (answers.length === 0) exit(BACKGROUND.code);
  if (promised === undefined) answers.at(-1)?.(BACKGROUND);
}

/** Whether a background error came, after which no command exits 0. */
export const failedInBackground = () => told.size > 0;

function startAnswering(answer: Answer): void {
  // First, since one of a package that throws ends the turn of those after it.
  if (answers.length === 0) for (const signal of SIGNALS) process.prependListener(signal, onSignal);
  answers.push(answer);
}

function stopAnswering(answer: Answer): void {
  // Not always the last: stopped work goes on, and ends while its release answers.
  answers.splice(answers.indexOf(answer), 1);
  if (answers.length > 0) return;

  for (const signal of SIGNALS) process.off(signal, onSignal);
  promised = undefined;
  counted.clear();
}

/** Runs `work`, with `answer` called on the first cause to stop until it ends or work inside it answers in its place. */
async function answering<T>(answer: Answer, work: () => Promise<T>): Promise<T> {
  startAnswering(answer);
  try {
    return await work();
  } finally {
    stopAnswering(answer);
  }
}

const MAY_MISS = 'what was running may be missing from the state, and the lock may be left.';

/** For all a command does from before it takes the lock until it has released it, where nothing inside stops its own way. */
export function finishing<T>(work: () => Promise<T>): Promise<T> {
  return answering((cause) => tell(cause, 'Finishing what was started and releasing the lock.', MAY_MISS), work);
}

/**
 * Work that stops between actions: the first cause to stop aborts it, and a Ctrl-C after that exits at once. Gives the exit code of
 * the cause beside what the work gave.
 */
export async function interruptible<T>(work: (signal: AbortSignal) => Promise<T>): Promise<{ value: T; stopCode?: number }> {
  const controller = new AbortController();
  let stopCode: number | undefined;
  const answer = (cause: Cause) => {
    tell(cause, 'Starting nothing new and waiting for what runs.', MAY_MISS);
    stopCode = cause.code;
    controller.abort();
  };
  // A microtask of a package may have told the command to stop since what came before.
  if (promised !== undefined) answer(promised.by);
  const value = await answering(answer, () => work(controller.signal));
  return { value, stopCode };
}

const tellReleasing = (cause: Cause) => tell(cause, 'Making sure no lock is left.', 'the lock may be left.');

export function reportLockLeft(error: unknown): void {
  console.error(styleText('red', LOCK_LEFT), describeLockLeft(error));
}

/** The process exits before it settles. */
const untilExit = () => new Promise<never>(() => {});

/** The process exits once the locks are released. */
async function stop(managers: readonly StateManager[], cause: Cause): Promise<void> {
  console.error(styleText('yellow', `\n${cause.stopped} Nothing was written.`));
  // Every error is reported and none rethrown: nothing awaits this, and the process still has to exit.
  const released = await answering(tellReleasing, () => Promise.allSettled(managers.map((manager) => manager.stop())));
  for (const result of released) if (result.status === 'rejected') reportLockLeft(result.reason);
  exit(cause.code);
}

/**
 * For work that writes no state, as a plan: what stops the command releases the locks `managers` hold and exits, with nothing else to wait
 * for. The work goes on while the release is under way, and what it gives then is not used. Not started at all where that came before it.
 */
export async function stoppedAtOnce<T>(managers: readonly StateManager[], work: () => Promise<T>): Promise<T> {
  let interrupted = false;
  const answer = (cause: Cause) => {
    interrupted = true;
    void stop(managers, cause);
  };
  if (promised !== undefined) {
    await stop(managers, promised.by);
    return await untilExit();
  }

  try {
    const value = await answering(answer, work);
    return interrupted ? await untilExit() : value;
  } catch (error) {
    if (interrupted) return await untilExit();

    throw error;
  }
}
