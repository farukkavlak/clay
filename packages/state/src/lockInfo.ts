import { ExpectedError, reasonOf } from '@clay/core';
import { isRecord } from '@clay/provider';
import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import os from 'node:os';

import { withoutByteOrderMark } from './byteOrderMark';

/** Who holds the state, so a second run can name it and tell one that is gone from one that runs. */
export interface LockInfo {
  readonly id: string;
  /** The command that took the lock, as `apply` or `state rm`. */
  readonly operation: string;
  readonly who: string;
  readonly host: string;
  readonly pid: number;
  /** An ISO 8601 time. */
  readonly created: string;
}

function userName(): string {
  try {
    return os.userInfo().username;
  } catch (error) {
    // A user the system has no entry for, as in some containers.
    if ((error as NodeJS.ErrnoException).code === 'ERR_SYSTEM_ERROR') return 'unknown';

    throw error;
  }
}

export function newLockInfo(operation: string): LockInfo {
  return { id: randomUUID(), operation, who: userName(), host: os.hostname(), pid: process.pid, created: new Date().toISOString() };
}

/** A pid of 0 or below names a process group to `kill`, not one process. */
function isLockInfo(value: unknown): value is LockInfo {
  if (!isRecord(value)) return false;

  const texts = ['id', 'operation', 'who', 'host', 'created'].every((key) => typeof value[key] === 'string');
  return texts && typeof value.pid === 'number' && Number.isInteger(value.pid) && value.pid > 0;
}

/** Undefined for what a lock that was cut short or written by something else holds. */
function lockInfoFrom(text: string): LockInfo | undefined {
  try {
    const value: unknown = JSON.parse(withoutByteOrderMark(text));
    return isLockInfo(value) ? value : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;

    throw error;
  }
}

/** A lock that is not UTF-8 names no run either, so the way to free it is still told. */
export function lockInfoIn(bytes: Uint8Array): LockInfo | undefined {
  return isUtf8(bytes) ? lockInfoFrom(Buffer.from(bytes).toString('utf8')) : undefined;
}

/** Signal 0 only asks whether the process is there; EPERM means it is, and belongs to another user. */
function runsHere(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;

    throw error;
  }
}

/** What to run to release lock `id`, which its run left behind. Names the default `workspace` too, as another one may be selected. */
export const forceUnlockWith = (id: string, workspace?: string) => `run clay force-unlock ${id}${workspace === undefined ? '' : ` with CLAY_WORKSPACE=${workspace}`}`;

function lockedMessage(holder: LockInfo | undefined, unnamed: string, workspace?: string): string {
  if (!holder) return `State is locked by a run that left no word of who it is. If that run is gone, ${unnamed}`;

  const { id, operation, who, host, pid, created } = holder;
  const by = `State is locked by ${operation} of ${who} on ${host}, pid ${pid}, since ${created}`;
  if (host === os.hostname() && !runsHere(pid)) return `${by}. No process ${pid} runs on this machine, so that run looks gone. If it is, ${forceUnlockWith(id, workspace)}`;

  return `${by}. If that run is gone, ${forceUnlockWith(id, workspace)}`;
}

/**
 * `unnamed` says how this backend releases a lock that names no run, which `clay force-unlock` cannot name either. `workspace` is unset
 * where the backend keeps one state.
 */
export class StateLocked extends ExpectedError {
  constructor(holder: LockInfo | undefined, unnamed: string, workspace?: string) {
    super(lockedMessage(holder, unnamed, workspace));
    this.name = 'StateLocked';
  }
}

/** The lock to release is not at the place asked. */
export class LockNotHere extends ExpectedError {
  constructor(message: string) {
    super(message);
    this.name = 'LockNotHere';
  }
}

export const noLockAt = (location: string) => new LockNotHere(`No lock is held at ${location}`);

export const notTakenAt = (location: string) => new LockNotHere(`${location} holds a lock this run did not take, so it is left in place`);

export function otherLockAt(location: string, holder: LockInfo | undefined, id: string): LockNotHere {
  const held = holder ? `lock ${holder.id}` : 'a lock that names no run';
  return new LockNotHere(`${location} holds ${held}, not ${id}, so it is left in place`);
}

/** The lock a release failed for. */
export interface LeftLock {
  readonly id: string;
  /** Unset where the backend keeps one state. */
  readonly workspace?: string;
  /** The place `init` moved the state from, where the lock is: `clay force-unlock` looks there no more. */
  readonly movedFrom?: string;
}

function leftMessage(cause: unknown, { id, workspace, movedFrom }: LeftLock): string {
  if (cause instanceof LockNotHere) return cause.message;

  const once = movedFrom === undefined ? '' : `, once the configuration keeps the state in ${movedFrom} again`;
  return `${reasonOf(cause)}. If it is still held, ${forceUnlockWith(id, workspace)}${once}`;
}

/** Says how to free a lock that may be left. What left it is in `failures`, as any of them may be a bug in Clay. */
export class LockMayBeLeft extends ExpectedError {
  constructor(
    message: string,
    readonly failures: readonly unknown[]
  ) {
    super(message, { cause: failures[0] });
    this.name = 'LockMayBeLeft';
  }
}

/** A release that failed, so the lock may still be held; the backend's error is its cause. */
export class LockNotReleased extends LockMayBeLeft {
  constructor(
    cause: unknown,
    readonly lock: LeftLock
  ) {
    super(leftMessage(cause, lock), [cause]);
    this.name = 'LockNotReleased';
  }
}

/** A run that failed, and then could not release what it had locked. */
export class FailedWithLocksLeft extends ExpectedError {
  constructor(
    readonly failure: unknown,
    /** Why each lock was not released. */
    readonly locksLeft: readonly unknown[]
  ) {
    super('The run failed, and a lock it took was not released', { cause: failure });
    this.name = 'FailedWithLocksLeft';
  }
}
