import { StateManager } from '@clay/state';
import os from 'node:os';
import { styleText } from 'node:util';

import { messageOf } from './printable';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

type Signal = (typeof SIGNALS)[number];

type Answer = (signal: Signal) => void;

/** npm passes on the Ctrl-C the terminal already sent to the whole group, so one press comes twice. */
const ONE_SIGNAL_MS = 500;

/** The last one answers a signal, so work inside other work is stopped its own way. */
const answers: Answer[] = [];

/** What to say before the exit the next Ctrl-C was promised to bring, whichever work it comes in. */
let promised: { by: Signal; left: string } | undefined;

/** When each signal was last counted. */
const counted = new Map<Signal, number>();

/** The exit code of a process a signal stopped. */
const exitCodeOf = (signal: Signal) => 128 + os.constants.signals[signal];

function exitNow(left: string): never {
  console.error(styleText('red', `Interrupted again. Exiting now: ${left}`));
  process.exit(exitCodeOf('SIGINT'));
}

function tell(signal: Signal, doing: string, left: string): void {
  const [received, next] = signal === 'SIGINT' ? ['Interrupt', 'Ctrl-C again'] : [signal, 'Ctrl-C'];
  console.error(styleText('yellow', `\n${received} received. ${doing} ${next} exits at once.`));
  promised = { by: signal, left };
}

function onSignal(signal: Signal): void {
  const now = performance.now();
  if (now - (counted.get(signal) ?? -Infinity) < ONE_SIGNAL_MS) return;

  counted.set(signal, now);
  if (promised === undefined) answers.at(-1)?.(signal);
  // What sends the others kills a slow process later, and the work may end before that.
  else if (signal === 'SIGINT') exitNow(promised.left);
}

function startAnswering(answer: Answer): void {
  if (answers.length === 0) for (const signal of SIGNALS) process.on(signal, onSignal);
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

/** Runs `work`, with `answer` called on the first signal until it ends or work inside it answers in its place. */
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
  return answering((signal) => tell(signal, 'Finishing what was started and releasing the lock.', MAY_MISS), work);
}

/**
 * Work that stops between actions: the first signal aborts it, and a Ctrl-C after that exits at once. Gives the exit code of the signal
 * beside what the work gave.
 */
export async function interruptible<T>(work: (signal: AbortSignal) => Promise<T>): Promise<{ value: T; stopCode?: number }> {
  const controller = new AbortController();
  let stopCode: number | undefined;
  const answer = (signal: Signal) => {
    tell(signal, 'Starting nothing new and waiting for what runs.', MAY_MISS);
    stopCode = exitCodeOf(signal);
    controller.abort();
  };
  const value = await answering(answer, () => work(controller.signal));
  return { value, stopCode };
}

const tellReleasing = (signal: Signal) => tell(signal, 'Making sure no lock is left.', 'the lock may be left.');

export function reportLockLeft(error: unknown): void {
  console.error(styleText('red', 'The lock could not be released:'), messageOf(error));
}

/** The process exits before it settles. */
const untilExit = () => new Promise<never>(() => {});

/** The process exits once the locks are released. */
async function stop(managers: readonly StateManager[], signal: Signal): Promise<void> {
  console.error(styleText('yellow', '\nInterrupted. Nothing was written.'));
  // Every error is reported and none rethrown: in a signal handler a rethrow is an unhandled rejection, and the process exits either way.
  const released = await answering(tellReleasing, () => Promise.allSettled(managers.map((manager) => manager.stop())));
  for (const result of released) if (result.status === 'rejected') reportLockLeft(result.reason);
  process.exit(exitCodeOf(signal));
}

/**
 * For work that writes no state, as a plan: a signal releases the locks `managers` hold and exits, with nothing else to wait for. The work
 * goes on while the release is under way, and what it gives then is not used. Not started at all where a signal came before it.
 */
export async function stoppedAtOnce<T>(managers: readonly StateManager[], work: () => Promise<T>): Promise<T> {
  let interrupted = false;
  const answer = (signal: Signal) => {
    interrupted = true;
    void stop(managers, signal);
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
