import fs from 'node:fs/promises';
import path from 'node:path';

import { missing } from './missing';

/** The directory a command runs in: `root`, or `dir` read from there. Spawn reports a missing directory as the shell not found, so it is checked first. */
export async function directoryOf(attribute: string, root: string, dir: string | undefined): Promise<string> {
  if (dir === undefined) return root;

  const full = path.resolve(root, dir);
  try {
    const stats = await fs.stat(full);
    if (stats.isDirectory()) return full;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  throw new Error(`${attribute} ${JSON.stringify(dir)} is not a directory`);
}
