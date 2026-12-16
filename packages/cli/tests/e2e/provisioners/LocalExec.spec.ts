import { State } from '@clay/core';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clayOutput } from '../helpers';

const step = (command: string) => `  provisioner "local-exec" {\n    command = "${command}"\n  }\n`;

/** A file at `name` made first on a replace, with a provisioner that appends a line to log.txt. */
const createsFirst = (name: string) =>
  `resource "local_file" "f" {\n  path    = "${name}"\n  content = "x"\n  lifecycle {\n    create_before_destroy = true\n  }\n${step('echo made >> log.txt')}}\n`;

/** Both files replaced, and b reads a, so b's old object goes before a's; b appends a line to log.txt when made. */
const readerReplaced = (suffix: string) =>
  `resource "local_file" "a" {\n  path    = "a${suffix}.txt"\n  content = "x"\n}\n` +
  `resource "local_file" "b" {\n  path    = "b${suffix}.txt"\n  content = local_file.a.path\n${step('echo made >> log.txt')}}\n`;

describe('a local-exec provisioner', () => {
  let dir: string;

  const clayIn = (...args: string[]) => clayOutput(dir, ...args);
  const file = (name: string) => path.join(dir, name);
  const read = (name: string) => fs.readFile(file(name), 'utf8');
  const write = (config: string) => fs.writeFile(file('main.clay'), config, 'utf8');
  const stateOf = async () => JSON.parse(await read('clay.state.json')) as State;

  /** What the command said on stdout and stderr, and the code it exited with. */
  const failure = async (...args: string[]): Promise<{ stdout: string; stderr: string; code: number }> => {
    try {
      await clayIn(...args);
    } catch (error) {
      const { stdout, stderr, code } = error as { stdout: string; stderr: string; code: number };
      return { stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr), code };
    }

    throw new Error('Expected the command to fail');
  };

  /** A file whose content is `content`, and a provisioner on it that appends a line to log.txt. */
  const logged = (name: string, content: string) =>
    write(`resource "local_file" "f" {\n  path    = "${name}"\n  content = "${content}"\n  provisioner "local-exec" {\n    command = "echo made >> log.txt"\n  }\n}\n`);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-local-exec-'));
    await clayIn('init');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('runs after the create, once what it reads is made, and the resource keeps it as a dependency', async () => {
    await write(
      'resource "local_file" "a" {\n  path    = "a.txt"\n  content = "hello"\n}\n' +
        'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command = "cat ${local_file.a.path} > copy.txt"\n  }\n}\n'
    );

    await clayIn('apply', '--yes');

    const state = await stateOf();
    expect(await read('copy.txt')).toBe('hello');
    expect(state.resources['null_resource.n'].dependencies).toEqual(['local_file.a']);
  });

  it('does not run on an update', async () => {
    await logged('a.txt', 'one');
    await clayIn('apply', '--yes');
    await logged('a.txt', 'two');

    await clayIn('apply', '--yes');

    expect(await read('a.txt')).toBe('two');
    expect(await read('log.txt')).toBe('made\n');
  });

  it('runs again on a replace', async () => {
    await logged('a.txt', 'one');
    await clayIn('apply', '--yes');
    await logged('b.txt', 'one');

    await clayIn('apply', '--yes');

    expect(await read('log.txt')).toBe('made\nmade\n');
  });

  it('runs again on a replace that makes the new object first', async () => {
    await write(createsFirst('a.txt'));
    await clayIn('apply', '--yes');
    await write(createsFirst('b.txt'));

    await clayIn('apply', '--yes');

    expect(await read('log.txt')).toBe('made\nmade\n');
  });

  it('runs again on a replace whose old object is destroyed before its turn', async () => {
    await write(readerReplaced('1'));
    await clayIn('apply', '--yes');
    await write(readerReplaced('2'));

    await clayIn('apply', '--yes');

    expect(await read('log.txt')).toBe('made\nmade\n');
  });

  it('is checked again at apply, once a value only the apply knows is known', async () => {
    await write(
      'resource "command_exec" "e" {\n  command = "printf %s \\"\\""\n}\n' +
        'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command = command_exec.e.stdout\n  }\n}\n'
    );

    const { stderr } = await failure('apply', '--yes');

    const state = await stateOf();
    expect(stderr).toContain('null_resource.n: local-exec "command" must not be empty');
    expect(state.resources['null_resource.n'].tainted).toBe(true);
  });

  it.each([
    ['null as the command', '  provisioner "local-exec" {\n    command = null\n  }\n', 'local-exec requires "command"', 'line 10', '    command = null'],
    ['a key the value does not have', '  provisioner "local-exec" {\n    command = var.m["b"]\n  }\n', 'var.m has no key "b"', 'line 10', '    command = var.m["b"]'],
    [
      'an empty command another block gives',
      '  provisioner "local-exec" {\n    command = local_file.a.content\n  }\n',
      'local-exec "command" must not be empty',
      'line 9',
      '  provisioner "local-exec" {',
    ],
    [
      'an empty working_dir',
      '  provisioner "local-exec" {\n    command     = "x"\n    working_dir = ""\n  }\n',
      'local-exec "working_dir" must not be empty',
      'line 9',
      '  provisioner "local-exec" {',
    ],
    [
      'a variable named with = in its environment',
      '  provisioner "local-exec" {\n    command     = "x"\n    environment = { "A=B" = "x" }\n  }\n',
      'local-exec "environment" cannot name a variable "A=B"',
      'line 9',
      '  provisioner "local-exec" {',
    ],
    [
      'an environment that is not a map of strings',
      '  provisioner "local-exec" {\n    command     = "x"\n    environment = ["x"]\n  }\n',
      'environment is a tuple, where local-exec takes a map',
      'line 11',
      '    environment = ["x"]',
    ],
  ])('is refused by plan for %s, where it is written', async (_, body, message, line, source) => {
    const declared = 'variable "m" {\n  default = { a = "x" }\n}\n' + 'resource "local_file" "a" {\n  path    = "a.txt"\n  content = ""\n}\n';
    await write(`${declared}resource "null_resource" "n" {\n${body}}\n`);

    const { stderr } = await failure('plan');

    expect(stderr).toContain(message);
    expect(stderr).toContain(`${line}, in resource "null_resource" "n"`);
    expect(stderr).toContain(source);
  });

  it('runs once for each instance, reading its own count.index', async () => {
    await write('resource "null_resource" "n" {\n  count = 2\n  provisioner "local-exec" {\n    command = "echo ${count.index} > ${count.index}.txt"\n  }\n}\n');

    await clayIn('apply', '--yes');

    expect([await read('0.txt'), await read('1.txt')]).toEqual(['0\n', '1\n']);
  });

  it('runs each in the order written, stops at one that fails, and leaves the object tainted', async () => {
    await write(`resource "null_resource" "n" {\n${step('echo 1 >> log.txt')}${step('exit 3')}${step('echo 3 >> log.txt')}}\n`);

    const { stderr, code } = await failure('apply', '--yes');

    const state = await stateOf();
    expect(code).toBe(1);
    expect(stderr).toContain('null_resource.n: local-exec failed: the command exited with 3');
    expect(await read('log.txt')).toBe('1\n');
    expect(state.resources['null_resource.n'].tainted).toBe(true);
  });

  it('goes on past one that fails with on_failure = continue, says so, and leaves the object whole', async () => {
    await write(
      'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command    = "exit 3"\n    on_failure = continue\n  }\n' +
        `${step('echo 2 >> log.txt')}}\n` +
        'resource "local_file" "after" {\n  path    = "after.txt"\n  content = null_resource.n.id\n}\n'
    );

    const stdout = await clayIn('apply', '--yes');

    const state = await stateOf();
    expect(stdout).toContain('  null_resource.n (local-exec): local-exec failed: the command exited with 3, and the apply goes on as on_failure = continue says\n');
    expect(await read('log.txt')).toBe('2\n');
    expect(await read('after.txt')).toBe(state.resources['null_resource.n'].attributes.id);
    expect(state.resources['null_resource.n'].tainted).toBeUndefined();
  });

  it('stops at one that fails with on_failure = fail, as it does without it', async () => {
    await write('resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command    = "exit 3"\n    on_failure = fail\n  }\n' + `${step('echo 2 >> log.txt')}}\n`);

    const { stderr } = await failure('apply', '--yes');

    const state = await stateOf();
    expect(stderr).toContain('null_resource.n: local-exec failed: the command exited with 3');
    expect(state.resources['null_resource.n'].tainted).toBe(true);
    await expect(read('log.txt')).rejects.toThrow('ENOENT');
  });

  it('shows how one with on_failure = continue ended, and not its sensitive command', async () => {
    await write(
      'variable "token" {\n  default   = "s3cr3t-token"\n  sensitive = true\n}\n' +
        'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command    = "false ${var.token}"\n    on_failure = continue\n  }\n}\n'
    );

    const stdout = await clayIn('apply', '--yes');

    expect(stdout).toContain('  null_resource.n (local-exec): local-exec failed: the command exited with 1, and the apply goes on as on_failure = continue says\n');
    expect(stdout).not.toContain('s3cr3t-token');
  });

  it('stops at a value refused at apply though on_failure = continue, since only a command that runs and fails goes on', async () => {
    await write(
      'resource "command_exec" "e" {\n  command = "printf %s \\"\\""\n}\n' +
        'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command    = command_exec.e.stdout\n    on_failure = continue\n  }\n}\n'
    );

    const { stderr } = await failure('apply', '--yes');

    const state = await stateOf();
    expect(stderr).toContain('null_resource.n: local-exec "command" must not be empty');
    expect(state.resources['null_resource.n'].tainted).toBe(true);
  });

  it('runs in working_dir, read from the directory Clay runs in, with the environment given', async () => {
    await fs.mkdir(file('sub'));
    await write(
      'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command     = "echo $GREETING x$LEFT. > greeting.txt"\n    working_dir = "sub"\n    environment = { GREETING = "hi", LEFT = null }\n  }\n}\n'
    );

    await clayIn('apply', '--yes');

    expect(await read('sub/greeting.txt')).toBe('hi x.\n');
  });

  it('fails, leaving the object tainted, when working_dir is not a directory', async () => {
    await write('resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command     = "echo ran"\n    working_dir = "nope"\n  }\n}\n');

    const { stdout, stderr } = await failure('apply', '--yes');

    const state = await stateOf();
    expect(stderr).toContain('null_resource.n: local-exec failed: working_dir "nope" is not a directory');
    expect(stdout).not.toContain('Executing');
    expect(state.resources['null_resource.n'].tainted).toBe(true);
  });

  it('is run again by the next apply, which replaces the tainted object and leaves the new one whole', async () => {
    await write('resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command = "test -f ready || exit 3"\n  }\n}\n');
    await failure('apply', '--yes');
    const before = await stateOf();
    await fs.writeFile(file('ready'), '', 'utf8');

    await clayIn('apply', '--yes');

    const after = await stateOf();
    expect(after.resources['null_resource.n'].tainted).toBeUndefined();
    expect(after.resources['null_resource.n'].attributes.id).not.toBe(before.resources['null_resource.n'].attributes.id);
  });

  it('shows how it ended, and not its sensitive command', async () => {
    await write(
      'variable "token" {\n  default   = "s3cr3t-token"\n  sensitive = true\n}\n' +
        'resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command = "false ${var.token}"\n  }\n}\n'
    );

    const { stderr } = await failure('apply', '--yes');

    expect(stderr).toContain('local-exec failed: the command exited with 1');
    expect(stderr).not.toContain('s3cr3t-token');
  });

  it('prints the command and each line it prints, on stdout and stderr, with the object and the provisioner, before the object is shown created', async () => {
    await write(`resource "null_resource" "n" {\n${step('echo one; echo two >&2')}}\n`);

    const stdout = await clayIn('apply', '--yes');

    const lines = ['Executing: "echo one; echo two >&2"', 'one', 'two'].map((line) => stdout.indexOf(`  null_resource.n (local-exec): ${line}\n`));
    expect(lines.every((at) => at >= 0)).toBe(true);
    expect(lines[0]).toBeLessThan(lines[1]);
    expect(Math.max(...lines)).toBeLessThan(stdout.indexOf('null_resource.n created'));
  });

  it('prints what it printed before it failed', async () => {
    await write(`resource "null_resource" "n" {\n${step('echo before; exit 3')}}\n`);

    const { stdout } = await failure('apply', '--yes');

    expect(stdout).toContain('  null_resource.n (local-exec): before\n');
  });

  it('does not print the command when it is quiet, and still prints what it prints', async () => {
    await write('resource "null_resource" "n" {\n  provisioner "local-exec" {\n    command = "echo one"\n    quiet   = true\n  }\n}\n');

    const stdout = await clayIn('apply', '--yes');

    expect(stdout).toContain('  null_resource.n (local-exec): one\n');
    expect(stdout).not.toContain('Executing');
  });

  it('prints a control character it prints as a character of its own', async () => {
    await write(`resource "null_resource" "n" {\n${step(String.raw`printf 'a\\033[31mb'`)}}\n`);

    const stdout = await clayIn('apply', '--yes');

    expect(stdout).toContain('  null_resource.n (local-exec): a\u241B[31mb\n');
  });

  it('prints none of what it prints, and says so once, when a value given to it is sensitive', async () => {
    await write('variable "token" {\n  default   = "s3cr3t-token"\n  sensitive = true\n}\n' + `resource "null_resource" "n" {\n${step('echo ${var.token}; echo two')}}\n`);

    const stdout = await clayIn('apply', '--yes');

    const said = '  null_resource.n (local-exec): a value given to it is sensitive, so what it prints is not shown\n';
    expect(stdout.split(said)).toHaveLength(2);
    expect(stdout).not.toContain('s3cr3t-token');
    expect(stdout).not.toContain('(local-exec): two');
  });

  it('reads the object it runs on through self, each instance its own, computed values and all', async () => {
    await write('resource "local_file" "f" {\n  count   = 2\n  path    = "f${count.index}.txt"\n  content = "x"\n' + step('echo ${self.id} > ${self.path}.id') + '}\n');

    await clayIn('apply', '--yes');

    const { resources } = await stateOf();
    expect(await read('f0.txt.id')).toBe(`${String(resources['local_file.f[0]'].attributes.id)}\n`);
    expect(await read('f1.txt.id')).toBe(`${String(resources['local_file.f[1]'].attributes.id)}\n`);
  });

  it('reads the new object through self when a plan replaces one, not the one it replaces', async () => {
    await write('resource "local_file" "f" {\n  path    = "a.txt"\n  content = "x"\n}\n');
    await clayIn('apply', '--yes');
    await write('resource "local_file" "f" {\n  path    = "b.txt"\n  content = "x"\n' + step('${self.path == "a.txt" ? "" : "echo ok > ok.txt"}') + '}\n');

    await clayIn('apply', '--yes');

    expect(await read('ok.txt')).toBe('ok\n');
  });

  it('is not checked by a plan that makes no object for it to run on', async () => {
    await write('resource "local_file" "f" {\n  path    = "a.txt"\n  content = "x"\n}\n');
    await clayIn('apply', '--yes');
    await write('resource "local_file" "f" {\n  path    = "a.txt"\n  content = "x"\n' + step('${self.path == "a.txt" ? "" : "echo ok"}') + '}\n');

    const output = await clayIn('plan');

    expect(output).toContain('No changes');
  });

  it('reads the object through self in an apply of a saved plan', async () => {
    await write('resource "null_resource" "n" {\n' + step('echo ${self.id} > id.txt') + '}\n');
    await clayIn('plan', '--out', 'saved.plan');

    await clayIn('apply', 'saved.plan');

    const { resources } = await stateOf();
    expect(await read('id.txt')).toBe(`${String(resources['null_resource.n'].attributes.id)}\n`);
  });

  it('reads the whole object through self', async () => {
    await write('resource "null_resource" "n" {\n  triggers = { a = "made" }\n' + step('echo ${self.triggers["a"]} > a.txt') + '}\n');

    await clayIn('apply', '--yes');

    expect(await read('a.txt')).toBe('made\n');
  });

  it('points at the name of an argument local-exec does not take', async () => {
    await write('resource "null_resource" "n" {\n  provisioner "local-exec" {\n    shell = "sh"\n  }\n}\n');

    const { stderr } = await failure('validate');

    expect(stderr).toContain('\n  3:     shell = "sh"\n         ^');
  });

  it('refuses an attribute self does not have in a block that makes no instance', async () => {
    await write('resource "null_resource" "n" {\n  count = 0\n' + step('echo ${self.nope}') + '}\n');

    const { stderr } = await failure('validate');

    expect(stderr).toContain('null_resource has no attribute "nope"');
    expect(stderr).toContain('line 4, in resource "null_resource" "n"');
  });

  it('shows how it ended, and not a sensitive value it reads through self', async () => {
    await write(
      'variable "token" {\n  default   = "s3cr3t-token"\n  sensitive = true\n}\n' +
        'resource "local_file" "f" {\n  path    = "f.txt"\n  content = var.token\n' +
        step('false ${self.content}') +
        '}\n'
    );

    const { stderr } = await failure('apply', '--yes');

    expect(stderr).toContain('local-exec failed: the command exited with 1');
    expect(stderr).not.toContain('s3cr3t-token');
  });

  it.each([
    ['a resource attribute', 'resource "null_resource" "n" {\n  triggers = { a = self.id }\n}\n', 'line 2, in resource "null_resource" "n"'],
    ['a count', 'resource "null_resource" "n" {\n  count = length(self.id)\n}\n', 'line 2, in resource "null_resource" "n"'],
    ['an output', 'output "o" {\n  value = self.id\n}\n', 'line 2, in output "o"'],
    ['a local', 'locals {\n  a = self.id\n}\n', 'line 2, in local "a"'],
    ['a data source', 'data "local_file" "d" {\n  path = self.id\n}\n', 'line 2, in data "local_file" "d"'],
  ])('refuses self outside a provisioner, in %s', async (_, config, place) => {
    await write(config);

    const { stderr } = await failure('validate');

    expect(stderr).toContain('self is only known inside a provisioner, as the object it runs on');
    expect(stderr).toContain(place);
  });

  it.each([
    ['a type no provisioner has', '  provisioner "remote" {}\n', 'There is no provisioner "remote"', 'line 2', '  provisioner "remote" {}'],
    ['an argument local-exec does not take', '  provisioner "local-exec" {\n    shell = "sh"\n  }\n', 'local-exec has no attribute "shell"', 'line 3', '    shell = "sh"'],
    ['no command', '  provisioner "local-exec" {}\n', 'local-exec requires "command"', 'line 2', '  provisioner "local-exec" {}'],
    ['a command that is not a string', '  provisioner "local-exec" {\n    command = ["a"]\n  }\n', 'command', 'line 3', '    command = ["a"]'],
    ['an empty command', '  provisioner "local-exec" {\n    command = ""\n  }\n', 'local-exec "command" must not be empty', 'line 2', '  provisioner "local-exec" {'],
    [
      'its own resource, which would wait for itself',
      '  provisioner "local-exec" {\n    command = null_resource.n.id\n  }\n',
      'Dependency cycle detected: null_resource.n -> null_resource.n',
      'line 3',
      '    command = null_resource.n.id',
    ],
    [
      'a resource no block declares',
      '  provisioner "local-exec" {\n    command = local_file.missing.path\n  }\n',
      'local_file.missing',
      'line 3',
      '    command = local_file.missing.path',
    ],
    [
      'an index on self',
      '  count = 1\n  provisioner "local-exec" {\n    command = self[0].id\n  }\n',
      'self is the one object a provisioner runs on, so it takes no index',
      'line 4',
      '    command = self[0].id',
    ],
  ])('is refused by validate for %s, where it is written', async (_, body, message, line, source) => {
    await write(`resource "null_resource" "n" {\n${body}}\n`);

    const { stderr } = await failure('validate');

    expect(stderr).toContain(message);
    expect(stderr).toContain(`${line}, in resource "null_resource" "n"`);
    expect(stderr).toContain(source);
  });
});
