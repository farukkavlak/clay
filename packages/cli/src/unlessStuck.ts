import { once } from 'node:events';

/** Fails work nothing can end any more: with nothing left to run, Node exits 0 whatever is still awaited. */
export async function unlessStuck<T>(work: () => Promise<T>): Promise<T> {
  const done = new AbortController();
  const stuck = async (): Promise<never> => {
    await once(process, 'beforeExit', { signal: done.signal });
    throw new Error('a call never ended, and nothing is left to run');
  };

  try {
    return await Promise.race([work(), stuck()]);
  } finally {
    done.abort();
  }
}
