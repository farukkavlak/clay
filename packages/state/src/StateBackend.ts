import { State, WrittenState } from '@clay/core';

import { LockInfo } from './lockInfo';

/** Kept where the state was before workspaces, so a configuration that names none goes on as it did. */
export const DEFAULT_WORKSPACE = 'default';

/** Holds the states of named workspaces, next to the default state. */
export const WORKSPACES_FOLDER = 'clay.workspaces';

/** What `init` remembers, so a later command can tell the configuration has moved the state. */
export interface BackendChoice {
  /** The package whose store it is, where one's. */
  readonly package?: string;
  readonly type: string;
  /** The same wherever the directory is moved to. */
  readonly where: string;
  /** Every setting the backend runs on, with the defaults filled in, so `init` can build it again. */
  readonly settings: Readonly<Record<string, string | number | boolean>>;
}

export interface StateBackend {
  /** Where the state lives, as a message names it. */
  readonly location: string;

  readonly choice: BackendChoice;

  /** Unset where the backend keeps one state. */
  readonly workspaceName?: string;

  /** Refuses a place no state can be kept in, saying why. */
  check(): Promise<void>;

  /** Whether a state was ever written, which `read` cannot tell from an empty one. */
  exists(): Promise<boolean>;

  read(): Promise<State>;

  /** Replaces the state and every line appended since. */
  write(state: WrittenState): Promise<void>;

  /** Adds lines of the journal, each ending in a newline, over the state last written; a backend without one is written whole instead. */
  append?(lines: readonly string[]): Promise<void>;

  /** Called under the lock. */
  writeIfAbsent(state: WrittenState): Promise<boolean>;

  /** Throws `StateLocked` while another run holds it. */
  lock(info: LockInfo): Promise<void>;

  /** Releases the lock taken with `id`, and no other. Throws `LockNotHere` where another one is held. */
  unlock(id: string): Promise<void>;

  /** Releases lock `id` whatever run took it, for one that is gone. Throws `LockNotHere` where no lock is held, or another one. */
  forceUnlock(id: string): Promise<void>;

  /** The backend of workspace `name`, the same whichever workspace it is called on. Absent where the backend keeps a single state. */
  workspace?(name: string): NamedWorkspace;

  /** The workspaces whose state exists, `default` first and always. Present wherever `workspace` is. */
  listWorkspaces?(): Promise<string[]>;

  /** Called before `lock` where the workspace may have no state yet, so the lock is not refused for that. */
  prepare?(): Promise<void>;
}

/** The backend of one workspace of a backend that keeps many. */
export interface NamedWorkspace extends StateBackend {
  /** Removes the state of a named workspace, called under its lock. */
  remove(): Promise<void>;
}
