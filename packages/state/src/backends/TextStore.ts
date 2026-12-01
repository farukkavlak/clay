export interface StoredText {
  readonly text: string;
  /** Changes with each write; what `deleteVersion` is given. */
  readonly version: string | undefined;
}

export interface ListedText {
  readonly key: string;
  readonly size: number | undefined;
}

/** The store refused a write as another request was on the same key, so what is there is to be read. */
export interface Raced {
  readonly raced: Error;
}

/** Texts kept by key, each written and read whole. A request with no answer throws `NoAnswer`, as it may have been done all the same. */
export interface TextStore {
  /** As a message names it. */
  readonly name: string;

  /** Where `key` is, as a message names it. */
  place(key: string): string;

  /** Why the store cannot hold `key`, to follow "would have", or undefined where it can. */
  tooLong(key: string): string | undefined;

  /** Undefined where no text is; a missing container of them all is an error. */
  get(key: string): Promise<StoredText | undefined>;

  put(key: string, text: string): Promise<void>;

  /** Decided by the store, so no other run can write in between. */
  putIfAbsent(key: string, text: string): Promise<'written' | 'present' | Raced>;

  /** Nothing to delete is no error. */
  delete(key: string): Promise<void>;

  /** Refused where the text is not `version` any more, or gone. */
  deleteVersion(key: string, version: string | undefined): Promise<'deleted' | Raced>;

  /** Every key that starts with `prefix`, a page at a time. */
  list(prefix: string): AsyncIterable<readonly ListedText[]>;
}
