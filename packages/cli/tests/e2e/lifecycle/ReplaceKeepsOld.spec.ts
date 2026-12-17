import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay } from '../helpers';

const run = (dir: string, ...args: string[]) => promisify(execFile)('node', [clay, ...args], { cwd: dir });

/** Another name replaces `a`. */
const a = (name: string) => `resource "local_file" "a" {\n  path    = "${name}"\n  content = "a"\n}\n`;

const command = (text: string) => `resource "command_exec" "c" {\n  command = "${text}"\n}\n`;

/** Reads `a`, so it is replaced with it and destroyed before it. */
const reader = (name: string, content: string) => `resource "local_file" "${name}" {\n  path    = "\${local_file.a.id}.${name}"\n  content = ${content}\n}\n`;

const BOTH = 'locals {\n  both = "${local_file.a.id} ${command_exec.c.stdout}"\n}\n';

/** Reads nothing at its path, so a new content changes it in place. */
const stays = (content: string) => `resource "local_file" "k" {\n  path    = "k.txt"\n  content = ${content}\n}\n`;

const DROPPED = 'resource "null_resource" "d" {\n  triggers = { of = local_file.a.id }\n  provisioner "local-exec" {\n    when    = destroy\n    command = "test -e go"\n  }\n}\n';

describe('a replace destroyed before its block', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-replace-keeps-'));
    await run(dir, 'init');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const apply = async (config: string) => {
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');
    return run(dir, 'apply', '--yes');
  };
  const made = async () => {
    const names = await fs.readdir(dir);
    return names.filter((name) => /^(old|new)/.test(name));
  };

  it.each([
    ['its block reads fails', (name: string, text: string) => a(name) + command(text) + reader('b', 'command_exec.c.stdout'), ['b']],
    ['its block reads through a local that reads the other replace too fails', (name: string, text: string) => a(name) + command(text) + BOTH + reader('b', 'local.both'), ['b']],
    [
      'another reader of the same replace reads fails',
      (name: string, text: string) => a(name) + command(text) + reader('b', 'command_exec.c.stdout') + reader('z', '"z"'),
      ['b', 'z'],
    ],
    [
      'has to let go of the other replace first fails',
      (name: string, text: string) => a(name) + command(text) + reader('b', '"b"') + stays(name === 'old' ? 'local_file.a.id' : 'command_exec.c.stdout'),
      ['b'],
    ],
  ])('keeps every old object where what %s', async (_, config, readers) => {
    const files = (name: string) => [name, ...readers.map((reads) => `${name}.${reads}`)];
    await apply(config('old', 'printf 1'));

    await expect(apply(config('new', 'exit 3'))).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('command_exec.c') as string });

    expect(await made()).toEqual(files('old'));
    await apply(config('new', 'printf 2'));
    expect(await made()).toEqual(files('new'));
  });

  it('keeps every old object where a reader dropped from the configuration cannot be destroyed', async () => {
    await apply(a('old') + reader('b', '"b"') + DROPPED);

    await expect(apply(a('new') + reader('b', '"b"'))).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('null_resource.d') as string });

    expect(await made()).toEqual(['old', 'old.b']);
    await fs.writeFile(path.join(dir, 'go'), '', 'utf8');
    await apply(a('new') + reader('b', '"b"'));
    expect(await made()).toEqual(['new', 'new.b']);
  });
});
