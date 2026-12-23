import { ExpectedError, utf8Text } from '@clay/core';
import { BackendBlock, ConfigError, isPackageName, spellBackend } from '@clay/parser';
import { isRecord, NoAnswer } from '@clay/provider';
import * as fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { BackendChoice, StateBackend } from '../StateBackend';
import { build, defaultLocal } from './build';
import { replaceSynced } from './durable';
import { NotReached } from './HttpBackend';
import { LocalBackend } from './LocalBackend';
import { Adopted, Approve, moveStates, namedWorkspaces, OldPlace, Stoppable, unstoppable } from './moveState';
import { Environment, recordSettings, unwritten } from './settings';
import { PackageStores } from './storeFrom';

const recordOf = (workingDir: string) => path.join(workingDir, '.clay', 'backend.json');

function parsedChoice(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;

    throw error;
  }
}

/** The place of a package's store is recorded too, so it can be told from another without the package. */
interface RecordedStore {
  readonly package: string;
  readonly where: string;
}

interface Recorded {
  readonly type: string;
  readonly settings: Record<string, unknown>;
  readonly store?: RecordedStore;
}

function storeIn({ package: pkg, where }: Record<string, unknown>): RecordedStore | undefined {
  return typeof pkg === 'string' && isPackageName(pkg) && typeof where === 'string' && where !== '' ? { package: pkg, where } : undefined;
}

/** A store's settings are read again only when it is opened, so they are held to their types here. */
const areStoreSettings = (settings: Record<string, unknown>): settings is Record<string, string | boolean> =>
  Object.values(settings).every((value) => typeof value === 'boolean' || (typeof value === 'string' && value !== ''));

function shapeOf(read: unknown): Recorded | undefined {
  if (!isRecord(read) || typeof read.type !== 'string' || !isRecord(read.settings)) return undefined;

  const { type, settings } = read;
  const names = Object.keys(read).sort().join(' ');
  if (names === 'settings type') return { type, settings };

  const store = names === 'package settings type where' && areStoreSettings(settings) ? storeIn(read) : undefined;
  return store && { type, settings, store };
}

/** What `init` wrote, or undefined where it wrote nothing. */
function recordedIn(workingDir: string): Recorded | undefined {
  const record = recordOf(workingDir);
  let content: string;

  try {
    content = utf8Text(fs.readFileSync(record), record);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;

    throw error;
  }

  const shape = shapeOf(parsedChoice(content));
  if (shape === undefined) throw unwritten(record);

  return shape;
}

/** The package `rememberedBackend` needs the stores of, where it needs one. */
export const rememberedPackage = (workingDir: string): string | undefined => recordedIn(workingDir)?.store?.package;

/** Built again from what `init` wrote, so it is checked as a block is. With no record, the state is where it is with no block. */
export function rememberedBackend(workingDir: string, env: Environment, from?: PackageStores): StateBackend {
  const recorded = recordedIn(workingDir);
  if (recorded?.store?.package !== from?.package) throw new Error('the stores of another package than the recorded one were loaded, which is a bug');
  if (recorded === undefined) return defaultLocal(workingDir);

  return build(recordSettings(recorded.type, recorded.settings, recordOf(workingDir), recorded.store !== undefined), workingDir, env, from);
}

/** What `init` took, read without the package it may come from. */
export function rememberedChoice(workingDir: string, env: Environment): BackendChoice {
  const recorded = recordedIn(workingDir);
  if (recorded?.store === undefined) return rememberedBackend(workingDir, env).choice;

  const { type, settings, store } = recorded;
  return { package: store.package, type, where: store.where, settings: settings as BackendChoice['settings'] };
}

/** Asks the place `init` took before, which may be gone for good. */
async function askedOfOldPlace<T>(workingDir: string, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof NoAnswer || error instanceof NotReached)
      throw new ExpectedError(
        `${error.message}. Whether a state is left there is not known; if that server is gone for good, remove ${recordOf(workingDir)} and run \`clay init\` again`,
        {
          cause: error,
        }
      );

    throw error;
  }
}

/** A journal alone counts where the state is a file, so what a stopped run recorded is not left unseen. */
function leftBehind(before: StateBackend, workingDir: string): Promise<boolean> {
  return before instanceof LocalBackend ? before.holdsAnything() : askedOfOldPlace(workingDir, () => before.exists());
}

/** Whether both name the same place, whatever the settings that reach it. */
export const isSamePlace = (a: BackendChoice, b: BackendChoice) => a.package === b.package && a.type === b.type && a.where === b.where;

function spelled(value: string | number | boolean | undefined): string {
  if (value === undefined) return 'unset';

  return typeof value === 'string' ? `"${value}"` : String(value);
}

/** The first setting the configuration gives otherwise than `init` took it, for the same place. */
function changed(before: BackendChoice, now: BackendChoice, backend: string): string | undefined {
  const name = [...Object.keys(now.settings), ...Object.keys(before.settings)].find((key) => now.settings[key] !== before.settings[key]);
  if (name === undefined) return undefined;

  return `${name} of ${backend} is ${spelled(now.settings[name])} in the configuration, and ${spelled(before.settings[name])} where \`clay init\` took it; run \`clay init\``;
}

/** Refuses a configuration that names another place than `init` last took, which would start from an empty state, or reaches it otherwise. */
export function checkBackend(backend: StateBackend, workingDir: string, env: Environment, block?: BackendBlock): void {
  const before = rememberedChoice(workingDir, env);
  const now = backend.choice;
  const message = isSamePlace(before, now)
    ? changed(before, now, block === undefined ? `backend "${now.type}"` : spellBackend(block))
    : `This directory keeps its state in "${before.where}" (${before.type}), and the configuration names "${now.where}" (${now.type}); run \`clay init\``;
  if (message === undefined) return;

  throw block ? new ConfigError(message, block.backendType.position) : new ExpectedError(message);
}

async function writeRecord({ package: pkg, type, where, settings }: BackendChoice, workingDir: string): Promise<void> {
  const record = pkg === undefined ? { type, settings } : { package: pkg, type, where, settings };
  // A record lost to a power loss would turn the next run to an empty local state.
  await replaceSynced(recordOf(workingDir), `${JSON.stringify(record)}\n`);
}

/** What `init` took before. */
export interface Previous {
  readonly choice: BackendChoice;
  /** Left out where the configuration still names that place. */
  readonly backend?: StateBackend;
  readonly manage: OldPlace['manage'];
}

/**
 * Takes what the configuration names, and moves the state of every workspace from the place `previous` holds once `approve` says so.
 * Called under the lock of `backend`; the other locks are taken, and what is there is read, through `stoppable`.
 */
export async function adoptBackend(backend: StateBackend, previous: Previous, workingDir: string, approve: Approve, stoppable: Stoppable = unstoppable): Promise<Adopted> {
  const { choice, backend: before, manage } = previous;
  if (isDeepStrictEqual(choice, backend.choice)) return {};

  // Compared again, as a package may by now name the same place in other words.
  if (before !== undefined && !isSamePlace(before.choice, backend.choice)) {
    const named = await stoppable(() => askedOfOldPlace(workingDir, () => namedWorkspaces(before, backend)));
    const left = named.length > 0 || (await stoppable(() => leftBehind(before, workingDir)));
    if (left) return moveStates(named, backend, { backend: before, manage }, approve, stoppable, () => writeRecord(backend.choice, workingDir));
  }

  await writeRecord(backend.choice, workingDir);
  return {};
}
