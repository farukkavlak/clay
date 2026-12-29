import { StateManager } from '@clay/state';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as interruptible from '../src/interruptible';

const SIGNALS: [NodeJS.Signals, number][] = [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
];

/** Work that ends or fails when the test says. */
function controlled() {
  let finish: (() => void) | undefined;
  let fail: (() => void) | undefined;
  const work = new Promise<string>((resolve, reject) => {
    finish = () => resolve('planned');
    fail = () => reject(new Error('This run is stopping, so it takes no lock'));
  });

  return { work, finish: () => finish?.(), fail: () => fail?.() };
}

describe('work a signal stops', () => {
  let printed: ReturnType<typeof vi.spyOn>;
  let exit: ReturnType<typeof vi.spyOn>;
  let listening: Map<NodeJS.Signals, NodeJS.SignalsListener[]>;
  let finishing: typeof interruptible.finishing;
  let runInterruptible: typeof interruptible.interruptible;
  let onBackgroundError: typeof interruptible.onBackgroundError;
  let stoppedAtOnce: typeof interruptible.stoppedAtOnce;

  beforeEach(async () => {
    // Stopped work never ends, so what it leaves in the module is its own test's.
    vi.resetModules();
    ({ finishing, interruptible: runInterruptible, onBackgroundError, stoppedAtOnce } = await import('../src/interruptible.js'));
    printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    listening = new Map(SIGNALS.map(([signal]) => [signal, process.listeners(signal)]));
  });

  afterEach(() => {
    // Work stopped by a signal never returns to remove its handler, as the process has exited.
    for (const [signal, before] of listening) for (const listener of process.listeners(signal)) if (!before.includes(listener)) process.off(signal, listener);
    printed.mockRestore();
    exit.mockRestore();
  });

  it.each([
    ['ends', (run: ReturnType<typeof controlled>) => run.finish()],
    ['fails', (run: ReturnType<typeof controlled>) => run.fail()],
  ])('gives nothing back from work that %s after Ctrl-C, and exits once the lock is released', async (_title, end) => {
    const manager = { stop: vi.fn().mockResolvedValue(undefined) } as Partial<StateManager> as StateManager;
    const run = controlled();
    let settled = false;
    void stoppedAtOnce([manager], () => run.work).finally(() => {
      settled = true;
    });

    process.emit('SIGINT', 'SIGINT');
    end(run);

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    await sleep(20);
    expect(manager.stop).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
  });

  it.each(SIGNALS)('exits with the code of %s once the lock is released', async (signal, code) => {
    const manager = { stop: vi.fn().mockResolvedValue(undefined) } as Partial<StateManager> as StateManager;
    void stoppedAtOnce([manager], () => controlled().work);

    process.emit(signal, signal);

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(code));
    expect(manager.stop).toHaveBeenCalledOnce();
  });

  it.each(SIGNALS)('starts no work after %s told work around it to finish, releases the lock and exits with its code', async (signal, code) => {
    const manager = { stop: vi.fn().mockResolvedValue(undefined) } as Partial<StateManager> as StateManager;
    const work = vi.fn().mockResolvedValue('planned');

    void finishing(async () => {
      process.emit(signal, signal);
      await stoppedAtOnce([manager], work);
    });

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(code));
    expect(manager.stop).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
  });

  it('starts a run as already stopped after a background error told work around it to finish', async () => {
    const run = await finishing(async () => {
      onBackgroundError(new Error('the socket closed'));
      return runInterruptible(async (signal) => signal.aborted);
    });

    expect(run).toEqual({ value: true, stopCode: 1 });
  });

  it('counts a signal once though another came between', async () => {
    await finishing(async () => {
      process.emit('SIGINT', 'SIGINT');
      process.emit('SIGTERM', 'SIGTERM');
      process.emit('SIGINT', 'SIGINT');
    });

    expect(printed).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });

  it('stops listening once the work has ended', async () => {
    await finishing(async () => {
      for (const [signal, before] of listening) expect(process.listenerCount(signal)).toBe(before.length + 1);
    });

    for (const [signal, before] of listening) expect(process.listeners(signal)).toEqual(before);
  });

  it('releases every lock it is given, and reports each one left', async () => {
    // The class of the modules loaded again for this test.
    const { ExpectedError } = await import('@clay/core');
    const left = { stop: vi.fn().mockRejectedValue(new ExpectedError('UNLOCK got 500')) } as Partial<StateManager> as StateManager;
    const released = { stop: vi.fn().mockResolvedValue(undefined) } as Partial<StateManager> as StateManager;
    void stoppedAtOnce([left, released], () => controlled().work);

    process.emit('SIGINT', 'SIGINT');

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    expect(released.stop).toHaveBeenCalledOnce();
    expect(printed).toHaveBeenCalledWith('The lock could not be released:', 'UNLOCK got 500');
  });
});
