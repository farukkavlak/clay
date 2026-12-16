import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay } from '../helpers';

/** Prints a byte that starts no UTF-8 character, so its stdout is null, which the plan cannot know. */
const BINARY = 'resource "command_exec" "e" {\n  command = "printf \'\\\\377\'"\n}\n';

/** A file whose content is the command's output, null only at apply. */
const file = (name: string) => `resource "local_file" "${name}" {\n  path    = "${name}.txt"\n  content = command_exec.e.stdout\n}\n`;

/** What failed, as the run printed it. */
async function failedApply(dir: string): Promise<string> {
  await promisify(execFile)('node', [clay, 'init'], { cwd: dir });
  try {
    await promisify(execFile)('node', [clay, 'apply', '--yes'], { cwd: dir });
  } catch (error) {
    return stripVTControlCharacters((error as { stderr: string }).stderr);
  }
  throw new Error('the apply did not fail');
}

describe('an action that fails at apply on what its block gives', () => {
  let dir: string;

  const write = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-failed-place-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('shows where a value read only now cannot be joined into a string', async () => {
    await write(`${BINARY}resource "local_file" "f" {\n  path    = "f.txt"\n  content = "got \${command_exec.e.stdout} here"\n}\n`);

    const stderr = await failedApply(dir);

    expect(stderr).toContain('local_file.f: command_exec.e.stdout is null and cannot be joined into a string');
    expect(stderr).toContain('on main.clay line 6, in resource "local_file" "f":');
    expect(stderr).toContain('\n  6:   content = "got ${command_exec.e.stdout} here"\n                        ^');
  });

  it('shows where a value it requires is null only now, and where that came from', async () => {
    await write(`${BINARY}resource "local_file" "f" {\n  path    = "f.txt"\n  content = command_exec.e.stdout\n}\n`);

    const stderr = await failedApply(dir);

    expect(stderr).toContain('local_file.f: local_file requires "content" or "content_base64", and command_exec.e.stdout, which it reads, is null');
    expect(stderr).toContain('on main.clay line 6, in resource "local_file" "f":');
    expect(stderr).toContain('\n  6:   content = command_exec.e.stdout\n                 ^');
  });

  it('names the module instance a failure is written in', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), `${BINARY}${file('a')}`, 'utf8');
    await write('module "m" { source = "./m" }\n');

    const stderr = await failedApply(dir);

    expect(stderr).toContain('module.m.local_file.a: local_file requires "content" or "content_base64"');
    expect(stderr).toContain('on m/main.clay line 6, in resource "local_file" "a":');
    expect(stderr).toContain('in module.m');
  });

  it('shows where each of several failures is written', async () => {
    await write(`${BINARY}${file('a')}${file('b')}`);

    const stderr = await failedApply(dir);

    expect(stderr).toContain('2 actions failed');
    expect(stderr).toContain('on main.clay line 6, in resource "local_file" "a":');
    expect(stderr).toContain('on main.clay line 10, in resource "local_file" "b":');
  });
});
