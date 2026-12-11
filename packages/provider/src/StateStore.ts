export interface StoredText {
  /** As the store holds them, which Clay reads as UTF-8 and refuses where they are not. */
  readonly bytes: Uint8Array;
  /** Changes with each write; what `deleteVersion` is given. */
  readonly version: string;
}

export interface ListedText {
  readonly key: string;
  readonly size: number | undefined;
}

/** The store refused a write as another request was on the same key, so what is there is to be read. */
export interface Raced {
  readonly raced: Error;
}

/** Texts kept by key, each written and read whole. A request with no answer throws the kit's `NoAnswer`, as it may have been done all the same. */
export interface TextStore {
  /** As a message names it. */
  readonly name: string;

  /** Where `key` is, as a message names it. Two places never give one text, and a setting that only says how a place is reached is no part of it: `init` moves the state where this changes. */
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
  deleteVersion(key: string, version: string): Promise<'deleted' | Raced>;

  /** Every key that starts with `prefix`, a page at a time. */
  list(prefix: string): AsyncIterable<readonly ListedText[]>;
}

/** A request that got no answer, or no whole one, so whether it was done is not known. */
export class NoAnswer extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'NoAnswer';
  }
}

/** A `url` is http or https and holds no credentials. */
export type StoreSetting =
  | { readonly type: 'text' | 'url'; readonly required?: boolean; readonly default?: string }
  | { readonly type: 'flag'; readonly required?: boolean; readonly default?: boolean };

export type StoreValues = Readonly<Record<string, string | boolean | undefined>>;

export interface OpenRequest {
  /** Where the default state is kept. */
  readonly key: string;
  /** Checked against `settings`, with the defaults filled in. */
  readonly values: StoreValues;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Refuses the value of `name`, where it is written. `problem` follows the name of the setting, as "is ...". */
  refuse(name: string, problem: string): never;
}

/** A place a provider can keep states in. */
export interface StateStore {
  /** What a backend block may set, besides `key`, which every store has. */
  readonly settings: Readonly<Record<string, StoreSetting>>;

  /** Names of credentials, refused in the block, which is checked in; each with where the store reads it, as a message names that. */
  readonly secrets?: Readonly<Record<string, string>>;

  /** Sends no request: a store is opened by commands that ask it nothing. */
  open(request: OpenRequest): TextStore;
}
