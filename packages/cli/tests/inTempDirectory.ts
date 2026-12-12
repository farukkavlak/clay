import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';

/** Runs each test of a file in a directory of its own, so the lock and the state a command writes land there. */
export function inTempDirectory(): void {
  const cwd = process.cwd();
  let dir = '';

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-cli-'));
    process.chdir(dir);
  });

  afterEach(async () => {
    process.chdir(cwd);
    await fs.rm(dir, { recursive: true, force: true });
  });
}
