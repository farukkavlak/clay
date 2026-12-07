import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clayOutput } from '../helpers';

/** A null_resource with `triggers = { v = "<value>" }` that appends a line to log.txt when made, and a file that holds its id. */
const triggered = (value: string) =>
  `resource "null_resource" "n" {\n  triggers = { v = "${value}" }\n  provisioner "local-exec" {\n    command = "echo made >> log.txt"\n  }\n}\n` +
  `resource "local_file" "id" {\n  path    = "id.txt"\n  content = null_resource.n.id\n}\n`;

describe('null_resource triggers', () => {
  let dir: string;

  const clayIn = (...args: string[]) => clayOutput(dir, ...args);
  const read = (name: string) => fs.readFile(path.join(dir, name), 'utf8');
  const write = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-triggers-'));
    await clayIn('init');
    await write(triggered('one'));
    await clayIn('apply', '--yes');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('plans a replace when they change', async () => {
    await write(triggered('two'));

    expect(await clayIn('plan')).toContain('null_resource.n will be replaced');
  });

  it('gives a resource that reads its id a new one when they change', async () => {
    const before = await read('id.txt');
    await write(triggered('two'));

    await clayIn('apply', '--yes');

    expect(await read('id.txt')).not.toBe(before);
  });

  it('runs its provisioner again when they change', async () => {
    await write(triggered('two'));

    await clayIn('apply', '--yes');

    expect(await read('log.txt')).toBe('made\nmade\n');
  });

  it('plans no change while they stay the same', async () => {
    expect(await clayIn('plan')).toContain('No changes.');
  });
});
