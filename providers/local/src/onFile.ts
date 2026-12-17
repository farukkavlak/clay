import type { ProviderKit } from '@clay/provider';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { isSystemError } from './failing';

/** What Clay does with a path, as a message says it. */
export interface Doing {
  /** Ends the sentence before the path, as `local_file cannot read`. */
  readonly failed: string;
  /** As the configuration writes it. */
  readonly written: string;
  readonly absolute: string;
  /** The settings the path comes from. */
  readonly quotes: readonly string[];
}

async function statsOf(absolute: string): Promise<Stats | undefined> {
  try {
    return await fs.stat(absolute);
  } catch (error) {
    if (!isSystemError(error)) throw error;

    return undefined;
  }
}

/** The file a path runs through, where a directory should be: the nearest entry that is there, unless it is a directory. */
async function fileAlong(absolute: string): Promise<string | undefined> {
  const parent = path.dirname(absolute);
  if (parent === absolute) return undefined;

  const stats = await statsOf(parent);
  if (stats === undefined) return await fileAlong(parent);

  return stats.isDirectory() ? undefined : parent;
}

/** In words for the mistakes a path makes often, which each system gives another code; any other as the system says it. */
async function reasonFor({ code = '', message }: NodeJS.ErrnoException, absolute: string): Promise<string> {
  if (['EISDIR', 'EPERM'].includes(code)) {
    const stats = await statsOf(absolute);
    if (stats?.isDirectory()) return `it is a directory, not a file (${code})`;
  }
  if (['EEXIST', 'ENOTDIR'].includes(code)) {
    const file = await fileAlong(absolute);
    if (file !== undefined) return `${JSON.stringify(file)} is a file, not a directory (${code})`;
  }
  if (['EACCES', 'EPERM'].includes(code)) return `the user Clay runs as has no permission (${code})`;

  return message;
}

/** Does `work` on a path; what the system refuses is said with the path and why. */
export async function onFile<T>({ Refusal }: Pick<ProviderKit, 'Refusal'>, { failed, written, absolute, quotes }: Doing, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isSystemError(error)) throw error;

    throw new Refusal(`${failed} ${JSON.stringify(written)}: ${await reasonFor(error, absolute)}`, { quotes, cause: error });
  }
}
