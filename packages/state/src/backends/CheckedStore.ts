import { askOutsideNow, ExpectedError, OutsideError } from '@clay/core';
import { ListedText, NoAnswer, Raced, StoredText, TextStore } from '@clay/provider';

import { objectOr, racedIn, storedIn, turnIn } from './storeAnswer';

/** Runs one call of a store, whose code is not Clay's: a call that never ends fails, and what it throws is an expected error. */
export type Guard = <T>(work: () => Promise<T>) => Promise<T>;

const CALLS = ['place', 'tooLong', 'get', 'put', 'putIfAbsent', 'delete', 'deleteVersion', 'list'];

type Call = (...given: unknown[]) => unknown;

/** The name of an opened store and its calls, each read once, as reading them runs its code. */
function partsOf(opened: unknown): { name: unknown; calls: [string, unknown][] } {
  try {
    return askOutsideNow(() => {
      const given = objectOr(opened);
      return { name: given.name, calls: CALLS.map((call) => [call, given[call]]) };
    });
  } catch (error) {
    if (!(error instanceof OutsideError)) throw error;
    throw new ExpectedError('the state store cannot be read', { cause: error });
  }
}

/** Every call is looked for before any request, as one missing at the release would leave the lock. */
function storeOf(opened: unknown): TextStore {
  const { name, calls } = partsOf(opened);
  const missing = calls.filter(([, call]) => typeof call !== 'function').map(([called]) => called);
  if (missing.length > 0) throw new ExpectedError(`the state store has no function ${missing.join(', ')}`);
  if (typeof name !== 'string' || name === '') throw new ExpectedError('the state store has no name');

  const own = calls.map(([called, call]) => [called, (...given: unknown[]) => Reflect.apply(call as Call, opened, given)]);
  return { name, ...Object.fromEntries(own) } as TextStore;
}

/** Holds a store to its contract: a lock with no version would be deleted whoever holds it. */
export class CheckedStore implements TextStore {
  readonly name: string;
  private readonly store: TextStore;

  constructor(
    opened: unknown,
    private readonly guard: Guard
  ) {
    this.store = storeOf(opened);
    this.name = this.store.name;
  }

  place(key: string): string {
    const place: unknown = askOutsideNow(() => this.store.place(key));
    if (typeof place !== 'string' || place === '') throw this.wrong('place', key);

    return place;
  }

  tooLong(key: string): string | undefined {
    const why: unknown = askOutsideNow(() => this.store.tooLong(key));
    if (why !== undefined && typeof why !== 'string') throw this.wrong('tooLong', key);

    return why;
  }

  async get(key: string): Promise<StoredText | undefined> {
    const answer: unknown = await this.guard(async () => this.store.get(key));
    if (answer === undefined) return undefined;

    return this.checked('get', key, () => storedIn(answer));
  }

  put(key: string, text: string): Promise<void> {
    return this.guard(async () => this.store.put(key, text));
  }

  /** An answer that says neither may hide a text that was written. */
  async putIfAbsent(key: string, text: string): Promise<'written' | 'present' | Raced> {
    const answer: unknown = await this.guard(async () => this.store.putIfAbsent(key, text));
    if (answer === 'written' || answer === 'present') return answer;

    return this.checked(
      'putIfAbsent',
      key,
      () => racedIn(answer),
      (wrong) => new NoAnswer(wrong.message, wrong)
    );
  }

  delete(key: string): Promise<void> {
    return this.guard(async () => this.store.delete(key));
  }

  async deleteVersion(key: string, version: string): Promise<'deleted' | Raced> {
    const answer: unknown = await this.guard(async () => this.store.deleteVersion(key, version));
    if (answer === 'deleted') return answer;

    return this.checked('deleteVersion', key, () => racedIn(answer));
  }

  async *list(prefix: string): AsyncGenerator<readonly ListedText[]> {
    const pages = await this.guard(async () => this.store.list(prefix)[Symbol.asyncIterator]());
    for (;;) {
      const answer: unknown = await this.guard(async () => pages.next());
      const turn = this.checked('list', prefix, () => turnIn(answer, prefix));
      if (turn === 'done') return;

      yield turn.page;
    }
  }

  /** What `read` finds in an answer, which is refused where it finds nothing or cannot be read. */
  private checked<T>(call: string, key: string, read: () => T | undefined, refusal = (wrong: Error) => wrong): T {
    let cause: unknown;
    try {
      const found = read();
      if (found !== undefined) return found;
    } catch (error) {
      if (!(error instanceof OutsideError)) throw error;
      cause = error;
    }

    throw refusal(this.wrong(call, key, cause));
  }

  private wrong(call: string, key: string, cause?: unknown): Error {
    return new ExpectedError(`the state store ${this.name} answered ${call} of "${key}" with what no store may answer, which is a bug in its package`, { cause });
  }
}
