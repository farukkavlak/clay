import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay } from '../helpers';

/** Its stdout, `hello`, is known only at apply. */
const COMMAND = 'resource "command_exec" "e" {\n  command = "printf hello"\n}\n';

/** Reads the command and nothing that fails. */
const APART = 'resource "local_file" "apart" {\n  path    = "apart.txt"\n  content = command_exec.e.stdout\n}\n';

/** Refuses the command's output, which only the apply knows. */
const MODULE =
  'variable "given" {\n  validation {\n    condition     = length(var.given) > 9\n    error_message = "given is not long enough"\n  }\n}\n' +
  'resource "local_file" "reader" {\n  path    = "reader.txt"\n  content = var.given\n}\n';

const file = (name: string, content: string) => `resource "local_file" "${name}" {\n  path    = "${name}.txt"\n  content = ${content}\n}\n`;

const run = (dir: string, ...args: string[]) => promisify(execFile)('node', [clay, ...args], { cwd: dir });

describe('a block that cannot be worked out again at apply', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-failed-block-'));
    await run(dir, 'init');
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), MODULE, 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const write = (config: string) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

  async function failedApply(config: string): Promise<{ code: number; stderr: string }> {
    await write(config);
    try {
      await run(dir, 'apply', '--yes');
    } catch (error) {
      const { code, stderr } = error as { code: number; stderr: string };
      return { code, stderr: stripVTControlCharacters(stderr) };
    }
    throw new Error('apply did not fail');
  }

  const printed = async (...args: string[]) => {
    const { stdout } = await run(dir, ...args);
    return stdout.trim();
  };
  const made = async () => {
    const names = await fs.readdir(dir);
    return names.filter((name) => name.endsWith('.txt'));
  };

  it.each([
    ['an output', 'output "o" { value = command_exec.e.stdout + 1 }', 'in output "o":'],
    ['a local', `locals { l = command_exec.e.stdout + 1 }\n${file('reader', 'local.l')}`, 'l = command_exec.e.stdout + 1'],
    ['a variable of a module', 'module "m" {\n  source = "./m"\n  given  = command_exec.e.stdout\n}', 'given is not long enough'],
    ['a data source', `data "local_file" "d" {\n  path = command_exec.e.stdout\n}\n${file('reader', 'data.local_file.d.content')}`, 'in data "local_file" "d":'],
  ])('makes what does not read %s, and not what does', async (_, block, place) => {
    const { code, stderr } = await failedApply(`${COMMAND}${block}\n${APART}`);

    expect(code).toBe(1);
    expect(stderr).toMatch(/^Apply failed: /);
    expect(stderr).toContain(place);
    expect(await made()).toEqual(['apart.txt']);
    const held = await printed('state', 'list');
    expect(held.split('\n').sort()).toEqual(['command_exec.e', 'local_file.apart']);
  });

  it('keeps the old value of an output that fails, and sets the others', async () => {
    await write(`${COMMAND}output "o" { value = "old" }\noutput "p" { value = "old" }`);
    await run(dir, 'apply', '--yes');

    await failedApply(`${COMMAND.replace('hello', 'other')}output "o" { value = command_exec.e.stdout + 1 }\noutput "p" { value = command_exec.e.stdout }`);

    expect(JSON.parse(await printed('output', '--json'))).toMatchObject({ o: { value: 'old' }, p: { value: 'other' } });
  });

  it('reports every failure, of a block or of an action', async () => {
    const { stderr } = await failedApply(
      `${COMMAND}output "o" { value = command_exec.e.stdout + 1 }\nresource "command_exec" "bad" { command = "exit 3" }\noutput "p" { value = command_exec.e.stdout + 2 }`
    );

    expect(stderr).toContain('Failed: command_exec.bad: ');
    expect(stderr).toContain('in output "o":');
    expect(stderr).toContain('in output "p":');
    expect(stderr).toContain('Apply failed: 3 errors');
  });
});
