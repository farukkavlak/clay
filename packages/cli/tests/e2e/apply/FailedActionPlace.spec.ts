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

/** Its block starts at line 2. */
const one = (content: string) => `# one file\nresource "local_file" "f" {\n  path    = "f.txt"\n  content = "${content}"\n}\n`;

/** `b` reads `a`, and a new name replaces both. */
const readingPair = (name: string) =>
  `resource "local_file" "a" {\n  path    = "${name}"\n  content = "a"\n}\nresource "local_file" "b" {\n  path    = "\${local_file.a.id}.b"\n  content = "b"\n}\n`;

const createFirst = (name: string) => `resource "local_file" "f" {\n  path    = "${name}"\n  content = "a"\n  lifecycle { create_before_destroy = true }\n}\n`;

const run = (dir: string, ...args: string[]) => promisify(execFile)('node', [clay, ...args], { cwd: dir });

/** What a command that fails printed. */
async function failed(dir: string, ...args: string[]): Promise<string> {
  try {
    await run(dir, ...args);
  } catch (error) {
    return stripVTControlCharacters((error as { stderr: string }).stderr);
  }
  throw new Error(`${args[0]} did not fail`);
}

async function failedApply(dir: string): Promise<string> {
  await run(dir, 'init');
  return await failed(dir, 'apply', '--yes');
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

    expect(stderr).toContain('Apply failed: 2 errors');
    expect(stderr).toContain('on main.clay line 6, in resource "local_file" "a":');
    expect(stderr).toContain('on main.clay line 10, in resource "local_file" "b":');
  });
});

describe('a provider that fails on an object', () => {
  let dir: string;

  const write = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

  /** A directory in place of the file it made, which is neither written, read nor removed as a file. */
  async function directoryFor(name: string): Promise<void> {
    await fs.rm(path.join(dir, name));
    await fs.mkdir(path.join(dir, name));
  }

  async function applied(config: string): Promise<void> {
    await write(config);
    await run(dir, 'init');
    await run(dir, 'apply', '--yes');
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-failed-provider-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('shows the block of a create', async () => {
    await fs.mkdir(path.join(dir, 'f.txt'));
    await write(one('a'));

    const stderr = await failedApply(dir);

    expect(stderr).toMatch(/^Apply failed: local_file\.f: .*f\.txt/);
    expect(stderr).toContain('\n\n  on main.clay line 2, in resource "local_file" "f":\n\n  2: resource "local_file" "f" {\n     ^');
  });

  it('shows the block of an update', async () => {
    await applied(one('a'));
    await directoryFor('f.txt');
    await write(one('b'));

    const stderr = await failed(dir, 'apply', '--yes', '--refresh=false');

    expect(stderr).toMatch(/^Apply failed: local_file\.f: .*f\.txt/);
    expect(stderr).toContain('on main.clay line 2, in resource "local_file" "f":');
  });

  it('shows the block of an object destroyed while its block is still written, in its module', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    const files = (count: number) =>
      fs.writeFile(path.join(dir, 'm', 'main.clay'), `resource "local_file" "f" {\n  count   = ${count}\n  path    = "f\${count.index}.txt"\n  content = "a"\n}\n`, 'utf8');
    await files(2);
    await applied('module "m" { source = "./m" }\n');
    await directoryFor('f1.txt');
    await files(1);

    const stderr = await failed(dir, 'apply', '--yes', '--refresh=false');

    expect(stderr).toMatch(/^Apply failed: module\.m\.local_file\.f\[1\]: .*f1\.txt/);
    expect(stderr).toContain('on m/main.clay line 1, in resource "local_file" "f":');
    expect(stderr).toContain('in module.m');
  });

  it('shows the block of an object a replace destroys before its turn, as it reads another replaced', async () => {
    await applied(readingPair('old'));
    await directoryFor('old.b');
    await write(readingPair('new'));

    const stderr = await failed(dir, 'apply', '--yes', '--refresh=false');

    expect(stderr).toMatch(/^Apply failed: local_file\.b: .*old\.b/);
    expect(stderr).toContain('on main.clay line 5, in resource "local_file" "b":');
  });

  it('shows the block of an old object a create-first replace cannot destroy', async () => {
    await applied(createFirst('old'));
    await directoryFor('old');
    await write(createFirst('new'));

    const stderr = await failed(dir, 'apply', '--yes', '--refresh=false');

    expect(stderr).toMatch(/^Apply failed: local_file\.f: .*old/);
    expect(stderr).toContain('on main.clay line 1, in resource "local_file" "f":');
  });

  it('names an object by its address alone in a destroy, which works out no resource block', async () => {
    await applied(one('a'));
    await directoryFor('f.txt');

    const saved = await run(dir, 'plan', '--destroy', '--refresh=false', '--out', 'p.plan');
    expect(saved.stdout).toContain('1 to destroy');
    const stderr = await failed(dir, 'apply', 'p.plan');

    expect(stderr).toMatch(/failed: local_file\.f: .*f\.txt/);
    expect(stderr).not.toContain('main.clay');
  });

  it('names an object whose block is gone by its address alone', async () => {
    await applied(one('a'));
    await directoryFor('f.txt');
    await write('');

    const stderr = await failed(dir, 'apply', '--yes', '--refresh=false');

    expect(stderr).toMatch(/^Apply failed: local_file\.f: .*f\.txt/);
    expect(stderr).not.toContain('main.clay');
  });

  it('shows the block of an object the plan cannot read', async () => {
    await applied(one('a'));
    await directoryFor('f.txt');

    const stderr = await failed(dir, 'plan');

    expect(stderr).toContain('Planning failed: local_file.f: ');
    expect(stderr).toContain('on main.clay line 2, in resource "local_file" "f":');
  });

  it('shows the provisioner that failed', async () => {
    await write('resource "null_resource" "n" {\n  provisioner "local-exec" { command = "true" }\n  provisioner "local-exec" { command = "exit 3" }\n}\n');

    const stderr = await failedApply(dir);

    expect(stderr).toContain('null_resource.n: local-exec failed: the command exited with 3');
    expect(stderr).toContain('on main.clay line 3, in resource "null_resource" "n":');
  });
});
