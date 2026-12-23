import { ExpectedError } from '@clay/core';

export class NeverEnded extends ExpectedError {
  constructor() {
    super('a call never ended, and nothing is left to run');
    this.name = 'NeverEnded';
  }
}

type Fail = (error: NeverEnded) => void;

/** Of work inside other work, the last to start fails first, so what it was is said and the outer work may still clean up. */
const running: Fail[] = [];

/** The immediate keeps Node running, as it asks only once about a call that is stuck after this one. */
function failLast(): void {
  const fail = running.at(-1);
  setImmediate(() => fail?.(new NeverEnded()));
}

/** Fails work nothing can end any more: with nothing left to run, Node exits 0 whatever is still awaited. */
export async function unlessStuck<T>(work: () => Promise<T>): Promise<T> {
  let fail!: Fail;
  const stuck = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  if (running.length === 0) process.on('beforeExit', failLast);
  running.push(fail);

  try {
    return await Promise.race([work(), stuck]);
  } finally {
    running.splice(running.indexOf(fail), 1);
    if (running.length === 0) process.off('beforeExit', failLast);
  }
}
