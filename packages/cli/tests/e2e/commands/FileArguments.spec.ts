import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay } from '../helpers';

const PLANNED = 'resource "local_file" "a" {\n  path    = "a.txt"\n  content = "one"\n}\n';
const CHANGED = `${PLANNED.replace('one', 'two')}resource "local_file" "b" {\n  path    = "b.txt"\n  content = "x"\n}\n`;

interface Ran {
  code: number;
  stderr: string;
}

describe('a file named on the command line', () => {
  let dir: string;

  const write = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');
  const exists = (name: string) =>
    fs.access(path.join(dir, name)).then(
      () => true,
      () => false
    );

  const run = async (...args: string[]): Promise<Ran> => {
    try {
      const { stderr } = await promisify(execFile)('node', [clay, ...args], { cwd: dir });
      return { code: 0, stderr: stripVTControlCharacters(stderr) };
    } catch (error) {
      const failed = error as Ran;
      return { code: failed.code, stderr: stripVTControlCharacters(failed.stderr) };
    }
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-file-arguments-'));
    await write(PLANNED);
    await run('init');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('applies a saved plan whose name starts with a dash, not the configuration changed since', async () => {
    await run('plan', '--out', './-saved.json');
    await write(CHANGED);

    const ran = await run('apply', '--yes', '--', '-saved.json');

    expect(ran.code).toBe(0);
    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('one');
    expect(await exists('b.txt')).toBe(false);
  });

  it.each([
    ['the plan file of apply', ['apply', '--yes', ''], 'plan-file is a file name, not empty'],
    ['--out of plan', ['plan', '--out', ''], '--out is a file name, not empty'],
    ['--var-file', ['plan', '--var-file', ''], '--var-file is a file name, not empty'],
  ])('refuses an empty name for %s before anything runs', async (_, args, message) => {
    const ran = await run(...args);

    expect(ran.code).toBe(1);
    expect(ran.stderr).toContain(message);
    expect(await exists('a.txt')).toBe(false);
  });
});
