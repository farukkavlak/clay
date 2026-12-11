import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay } from '../helpers';

const CONFIG = 'variable "v" {\n  default = "x"\n}\noutput "o" {\n  value = var.v\n}\n';

/** Valid on its first line and not on its second. */
const BAD = Buffer.concat([Buffer.from('{\n"'), Buffer.from([0xfe]), Buffer.from('"\n')]);

interface Ran {
  code: number;
  stderr: string;
}

describe('a file that is not UTF-8 text', () => {
  let dir: string;

  const run = async (...args: string[]): Promise<Ran> => {
    try {
      const { stderr } = await promisify(execFile)('node', [clay, ...args], { cwd: dir });
      return { code: 0, stderr: stripVTControlCharacters(stderr) };
    } catch (error) {
      const failed = error as Ran;
      return { code: failed.code, stderr: stripVTControlCharacters(failed.stderr) };
    }
  };

  const spoil = (name: string) => fs.writeFile(path.join(dir, name), BAD);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-not-utf8-'));
    await fs.writeFile(path.join(dir, 'main.clay'), CONFIG, 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a configuration file', 'main.clay', ['plan'], 'main.clay line 2'],
    ['a module file', 'm/main.clay', ['plan'], 'm/main.clay line 2'],
    ['a file of variables named on the command line', 'given.clayvars', ['plan', '--var-file', 'given.clayvars'], 'given.clayvars line 2'],
    ['the file of variables read without a flag', 'clay.clayvars', ['plan'], 'clay.clayvars line 2'],
    ['a saved plan', 'saved.json', ['apply', 'saved.json'], 'saved.json line 2'],
    ['the state', 'clay.state.json', ['plan'], 'clay.state.json line 2'],
    ['the workspace selected', '.clay/workspace', ['plan'], '.clay/workspace line 2'],
    ['what init remembers of the backend', '.clay/backend.json', ['plan'], '.clay/backend.json line 2'],
  ])('is refused where it is %s, with its line', async (_, name, args, refused) => {
    await fs.mkdir(path.join(dir, '.clay'), { recursive: true });
    await fs.mkdir(path.join(dir, 'm'), { recursive: true });
    if (name.startsWith('m/')) await fs.appendFile(path.join(dir, 'main.clay'), 'module "m" {\n  source = "./m"\n}\n', 'utf8');
    await spoil(name);

    const { code, stderr } = await run(...args);

    expect(code).toBe(1);
    expect(stderr).toContain(`${refused} is not UTF-8 text`);
  });

  it('is a lock that names no run, so no byte of it is shown and the way to free it is told', async () => {
    const lock = { id: 'x', operation: 'apply', who: 'ann', host: 'h', pid: 2 ** 22, created: '2026-01-01T00:00:00Z' };
    const [before, after] = JSON.stringify(lock).split('ann');
    await fs.writeFile(path.join(dir, 'clay.state.json.lock'), Buffer.concat([Buffer.from(before), Buffer.from([0xfe]), Buffer.from(after)]));

    const { code, stderr } = await run('plan');

    expect(code).toBe(1);
    expect(stderr).toContain(`State is locked by a run that left no word of who it is. If that run is gone, remove ${path.join(await fs.realpath(dir), 'clay.state.json.lock')}`);
  });

  it('is refused where it is the journal of a stopped run, read beside the state', async () => {
    await run('apply', '--yes');
    await spoil('clay.state.json.journal');

    const { code, stderr } = await run('plan');

    expect(code).toBe(1);
    expect(stderr).toContain('clay.state.json.journal line 2 is not UTF-8 text');
  });
});
