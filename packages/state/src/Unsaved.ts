import { State } from '@clay/core';

/** Where the state of a run goes when its backend does not take it. */
export interface UnsavedPlace {
  readonly name: string;
  /** What to run to put the state back. */
  readonly pushWith: string;
  write(state: State): Promise<void>;
  remove(): Promise<void>;
}

/** What a run changed that its state does not hold, and the file the whole state is in instead. */
export interface UnsavedChanges {
  readonly addresses: readonly string[];
  readonly file: string;
  readonly pushWith: string;
  /** Why the file could not be written either; `before` where it holds the state from an earlier failed write of the run. */
  readonly failure?: { readonly error: unknown; readonly before: boolean };
}

/** Follows which changes of a run no write has saved, and keeps its whole state in `place` for as long as there are any. */
export class Unsaved {
  /** The addresses whose record failed, until a whole write holds them. */
  private readonly missing = new Set<string>();
  /** Whether the file is there and this run wrote it, so one it did not write is never removed. */
  private written = false;
  private failure: UnsavedChanges['failure'];
  private highest = 0;
  /** The file, where the state was saved after all and it could not be removed. */
  left: { readonly file: string; readonly error: unknown } | undefined;

  /** Given by a run that changes objects, which only its state remembers. */
  constructor(private readonly place?: UnsavedPlace) {}

  /** Undefined where the state holds all the run changed. */
  get changes(): UnsavedChanges | undefined {
    if (!this.place || this.missing.size === 0) return undefined;

    return { addresses: [...this.missing], file: this.place.name, pushWith: this.place.pushWith, ...(this.failure && { failure: this.failure }) };
  }

  /**
   * After a write at `serial` that failed, which was to record `keys`. At once, as a run killed before its end would lose what it made.
   * At the highest serial tried, as the backend may have taken a write whose answer was lost, and a push of an older state is refused.
   */
  async failed(state: State, serial: number, keys: readonly string[]): Promise<void> {
    for (const key of keys) this.missing.add(key);
    this.highest = Math.max(this.highest, serial);
    if (!this.place || this.missing.size === 0) return;

    try {
      await this.place.write({ ...state, serial: this.highest });
      this.written = true;
      this.failure = undefined;
    } catch (error) {
      // Whatever stopped it is told beside the failed write, which the caller throws.
      this.failure = { error, before: this.written };
    }
  }

  /** After a whole write that worked. */
  async saved(): Promise<void> {
    this.missing.clear();
    if (!this.place || !this.written) return;

    this.written = false;
    try {
      await this.place.remove();
    } catch (error) {
      // Whatever stopped it, the state is saved, so the write has not failed.
      this.left = { file: this.place.name, error };
    }
  }
}
