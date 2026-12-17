import type { ProviderKit } from '@clay/provider';
import fs from 'node:fs/promises';
import path from 'node:path';

import { missing } from './missing';
import { onFile } from './onFile';

async function isDirectory(full: string): Promise<boolean> {
  try {
    const stats = await fs.stat(full);
    return stats.isDirectory();
  } catch (error) {
    if (!missing(error)) throw error;

    return false;
  }
}

/** The directory a command runs in: `root`, or `dir` read from there. Spawn reports a missing directory as the shell not found, so it is checked first. */
export async function directoryOf(kit: Pick<ProviderKit, 'Refusal'>, attribute: string, root: string, dir: string | undefined): Promise<string> {
  if (dir === undefined) return root;

  const full = path.resolve(root, dir);
  const quotes = [attribute];
  const found = await onFile(kit, { failed: `Clay cannot reach ${attribute}`, written: dir, absolute: full, quotes }, () => isDirectory(full));
  if (!found) throw new kit.Refusal(`${attribute} ${JSON.stringify(dir)} is not a directory`, { quotes });

  return full;
}
