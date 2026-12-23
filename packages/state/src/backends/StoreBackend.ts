import { emptyState, ExpectedError, OutsideError, State, utf8Text, WrittenState } from '@clay/core';
import { NoAnswer, Raced, StoredText, TextStore } from '@clay/provider';

import { LockInfo, lockInfoIn, noLockAt, notTakenAt, otherLockAt, StateLocked } from '../lockInfo';
import { BackendChoice, DEFAULT_WORKSPACE, NamedWorkspace } from '../StateBackend';
import { parseState, serializeState } from '../stateFile';
import { mayHold, releasedLock } from './failedLock';
import { noWorkspace, refuseIfGone, workspaceKey, workspaceOfKey, workspacesPrefix } from './workspaces';

/** The state is one text of the store, and its lock another beside it, written only where none is. A named workspace has one of each of its own. */
export class StoreBackend implements NamedWorkspace {
  readonly location: string;
  private readonly stateKey: string;
  private readonly lockKey: string;
  private readonly lockLocation: string;
  /** Set by `prepare`, as `workspace new` makes the workspace whose lock it then takes. */
  private making = false;

  /** `key` is the default workspace's, whichever workspace this is. */
  constructor(
    private readonly store: TextStore,
    private readonly key: string,
    readonly choice: BackendChoice,
    readonly workspaceName: string = DEFAULT_WORKSPACE
  ) {
    this.stateKey = workspaceKey(key, workspaceName);
    this.location = store.place(this.stateKey);
    this.lockKey = `${this.stateKey}.lock`;
    this.lockLocation = store.place(this.lockKey);
  }

  workspace(name: string): StoreBackend {
    return new StoreBackend(this.store, this.key, this.choice, name);
  }

  /** Every key is listed, so finding the workspaces takes no request for each. An empty text is no state, as `exists` reads it. */
  async listWorkspaces(): Promise<string[]> {
    const named: string[] = [];
    for await (const page of this.store.list(workspacesPrefix(this.key)))
      for (const { key, size } of page) {
        const name = size === 0 ? undefined : workspaceOfKey(this.key, key);
        if (name !== undefined) named.push(name);
      }

    return [DEFAULT_WORKSPACE, ...named.sort()];
  }

  /** A store has no folders to make, so only the length of the lock's key is left to check. */
  async prepare(): Promise<void> {
    if (this.workspaceName === DEFAULT_WORKSPACE) return;

    const tooLong = this.store.tooLong(this.lockKey);
    if (tooLong !== undefined) throw new ExpectedError(`The lock of workspace "${this.workspaceName}" would have ${tooLong}; use a shorter key in the backend block`);

    this.making = true;
  }

  async remove(): Promise<void> {
    if (this.workspaceName === DEFAULT_WORKSPACE) throw new ExpectedError('The state of the default workspace is not removed');

    await this.store.delete(this.stateKey);
  }

  async check(): Promise<void> {
    await this.stored(this.stateKey);
  }

  async exists(): Promise<boolean> {
    return (await this.stored(this.stateKey)) !== undefined;
  }

  async read(): Promise<State> {
    const stored = await this.stored(this.stateKey);
    if (stored !== undefined) return parseState(utf8Text(stored.bytes, this.location), this.location);
    if (this.mustExist) throw this.missing();

    return emptyState();
  }

  async write(state: WrittenState): Promise<void> {
    await this.store.put(this.stateKey, serializeState(state));
  }

  /**
   * What the store refuses is read: the same text is this write, taken by a try whose answer was lost and found by the try sent again, and
   * an empty text is no state.
   */
  async writeIfAbsent(state: WrittenState): Promise<boolean> {
    const text = serializeState(state);
    const put = await this.store.putIfAbsent(this.stateKey, text);
    if (put === 'written') return true;
    if (put !== 'present') throw new OutsideError(put.raced);

    const stored = await this.stored(this.stateKey);
    if (stored !== undefined) return Buffer.from(text, 'utf8').equals(stored.bytes);

    await this.write(state);
    return true;
  }

  /** A lock released between the refusal and the read is tried once more. A named workspace deleted while this run waited is refused. */
  async lock(info: LockInfo): Promise<void> {
    const held = await this.asked(info);
    if (held !== 'taken') throw new StateLocked(held === 'gone' ? undefined : held, `remove ${this.lockLocation}`, this.workspaceName);
    if (this.mustExist) await refuseIfGone(this, info.id, this.workspaceName, () => this.missing());
  }

  /** A store asked for the lock may have taken it whatever it throws. One that gives no answer is not asked again. */
  private async asked(info: LockInfo): Promise<'taken' | 'gone' | LockInfo | undefined> {
    try {
      const held = await this.heldBy(info);
      return held === 'gone' ? await this.heldBy(info) : held;
    } catch (error) {
      if (error instanceof NoAnswer) throw mayHold(error, this.store.name, info.id, this.workspaceName);

      throw await releasedLock(error, (other) => this.release(info.id, other), this.store.name, info.id, this.workspaceName);
    }
  }

  /** A named workspace has a state, but where `workspace new` is making it; the default one runs without. */
  private get mustExist(): boolean {
    return this.workspaceName !== DEFAULT_WORKSPACE && !this.making;
  }

  private missing(): Error {
    return new ExpectedError(noWorkspace(this.workspaceName));
  }

  /** A try sent again, after the answer to one the store took was lost, finds the lock held by this run's own id. */
  private async heldBy(info: LockInfo): Promise<'taken' | 'gone' | LockInfo | undefined> {
    if ((await this.store.putIfAbsent(this.lockKey, JSON.stringify(info))) === 'written') return 'taken';

    const stored = await this.stored(this.lockKey);
    if (stored === undefined) return 'gone';

    const holder = lockInfoIn(stored.bytes);
    return holder?.id === info.id ? 'taken' : holder;
  }

  async unlock(id: string): Promise<void> {
    await this.release(id, () => notTakenAt(this.lockLocation));
  }

  async forceUnlock(id: string): Promise<void> {
    const found = await this.release(id, (holder) => otherLockAt(this.lockLocation, holder, id));
    if (!found) throw noLockAt(this.lockLocation);
  }

  /** Stores answer a delete the lock changed under in different ways, so the lock read again decides. */
  private async release(id: string, other: (holder: LockInfo | undefined) => Error): Promise<boolean> {
    const first = await this.deleteHeldBy(id, other);
    if (first === 'none') return false;
    if (first === 'deleted') return true;

    const again = await this.deleteHeldBy(id, other);
    if (again !== 'none' && again !== 'deleted') throw new OutsideError(again.raced);
    return true;
  }

  private async deleteHeldBy(id: string, other: (holder: LockInfo | undefined) => Error): Promise<'none' | 'deleted' | Raced> {
    const stored = await this.stored(this.lockKey);
    if (stored === undefined) return 'none';

    const holder = lockInfoIn(stored.bytes);
    if (holder?.id !== id) throw other(holder);

    return this.store.deleteVersion(this.lockKey, stored.version);
  }

  /** Undefined where no text is, or an empty one. */
  private async stored(key: string): Promise<StoredText | undefined> {
    const stored = await this.store.get(key);
    return stored?.bytes.length === 0 ? undefined : stored;
  }
}
