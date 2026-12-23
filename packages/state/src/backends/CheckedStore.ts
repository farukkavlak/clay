import { askOutsideNow, ExpectedError } from '@clay/core';
import { ListedText, NoAnswer, Raced, StoredText, TextStore } from '@clay/provider';

/** Runs one call of a store, whose code is not Clay's: a call that never ends fails, and what it throws is an expected error. */
export type Guard = <T>(work: () => Promise<T>) => Promise<T>;

export const isObject = (answer: unknown): answer is Record<string, unknown> => typeof answer === 'object' && answer !== null;

const isStored = (answer: unknown): answer is StoredText => isObject(answer) && answer.bytes instanceof Uint8Array && typeof answer.version === 'string' && answer.version !== '';

const isRaced = (answer: unknown): answer is Raced => isObject(answer) && answer.raced instanceof Error;

const isSize = (size: unknown) => size === undefined || typeof size === 'number';

const isPage = (page: unknown, prefix: string): page is readonly ListedText[] =>
  Array.isArray(page) && page.every((listed: unknown) => isObject(listed) && typeof listed.key === 'string' && listed.key.startsWith(prefix) && isSize(listed.size));

const CALLS = ['place', 'tooLong', 'get', 'put', 'putIfAbsent', 'delete', 'deleteVersion', 'list'];

/** Looked for before any request, as one missing at the release would leave the lock. */
const missingIn = (store: unknown) => CALLS.filter((call) => !isObject(store) || typeof store[call] !== 'function');

const isStore = (store: unknown): store is TextStore => missingIn(store).length === 0;

/** Holds a store to its contract: a lock with no version would be deleted whoever holds it. */
export class CheckedStore implements TextStore {
  readonly name: string;
  private readonly store: TextStore;

  constructor(
    opened: unknown,
    private readonly guard: Guard
  ) {
    if (!isStore(opened)) throw new ExpectedError(`the state store has no function ${missingIn(opened).join(', ')}`);

    this.store = opened;
    this.name = opened.name;
    if (typeof this.name !== 'string' || this.name === '') throw new ExpectedError('the state store has no name');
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
    if (answer !== undefined && !isStored(answer)) throw this.wrong('get', key);

    return answer;
  }

  put(key: string, text: string): Promise<void> {
    return this.guard(async () => this.store.put(key, text));
  }

  /** An answer that says neither may hide a text that was written. */
  async putIfAbsent(key: string, text: string): Promise<'written' | 'present' | Raced> {
    const answer: unknown = await this.guard(async () => this.store.putIfAbsent(key, text));
    if (answer === 'written' || answer === 'present' || isRaced(answer)) return answer;

    const wrong = this.wrong('putIfAbsent', key);
    throw new NoAnswer(wrong.message, wrong);
  }

  delete(key: string): Promise<void> {
    return this.guard(async () => this.store.delete(key));
  }

  async deleteVersion(key: string, version: string): Promise<'deleted' | Raced> {
    const answer: unknown = await this.guard(async () => this.store.deleteVersion(key, version));
    if (answer !== 'deleted' && !isRaced(answer)) throw this.wrong('deleteVersion', key);

    return answer;
  }

  async *list(prefix: string): AsyncGenerator<readonly ListedText[]> {
    const pages = await this.guard(async () => this.store.list(prefix)[Symbol.asyncIterator]());
    for (;;) {
      const next: unknown = await this.guard(async () => pages.next());
      if (isObject(next) && next.done === true) return;
      if (!isObject(next) || !isPage(next.value, prefix)) throw this.wrong('list', prefix);

      yield next.value;
    }
  }

  private wrong(call: string, key: string): Error {
    return new ExpectedError(`the state store ${this.name} answered ${call} of "${key}" with what no store may answer, which is a bug in its package`);
  }
}
