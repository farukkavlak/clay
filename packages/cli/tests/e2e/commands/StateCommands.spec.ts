import assert from 'node:assert';
import { kit, types } from '@clay/provider';
import { isWritten } from '@clay/core';
import { localProvider } from '@clay/provider-local';
import { LocalBackend, StateManager } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, failureIn, orchestratorIn, refusalIn } from '../helpers';
import { start } from '../start';

const keyed = (name: string, key: string) => `resource "null_resource" "${name}" {\n  for_each = { "${key}" = "x" }\n}\n`;

describe('state and output against a real state file', () => {
  let dir: string;

  const config = () => `
    variable "greeting" { default = "hi" }
    resource "local_file" "a" {
      path = "${path.join(dir, 'a.txt')}"
      content = "hello"
    }
    output "file" { value = "\${local_file.a.id}" }
  `;

  const newOrchestrator = () => orchestratorIn(dir);

  const run = async (configContent: string) => {
    for await (const event of start(newOrchestrator(), configContent)) if (event.type === 'failed') throw event.error;
  };

  const applyConfig = () => run(config());

  const stored = () => new LocalBackend(dir).read();

  const chained = () => `
    resource "local_file" "a" {
      path = "${path.join(dir, 'a.txt')}"
      content = "hello"
    }
    resource "local_file" "b" {
      path = "${path.join(dir, 'b.txt')}"
      content = "\${local_file.a.content}"
    }
  `;

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'clay-state-cmd-')));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('lists the resources an apply wrote', async () => {
    await applyConfig();

    const output = await clayOutput(dir, 'state', 'list');

    expect(output).toBe('local_file.a\n');
  });

  it('lists the instances of a count in the order of their index', async () => {
    await run('resource "null_resource" "r" {\n  count = 11\n}\n');

    const output = await clayOutput(dir, 'state', 'list');

    expect(output).toBe(Array.from({ length: 11 }, (_, index) => `null_resource.r[${index}]\n`).join(''));
  });

  it('shows a resource an apply wrote', async () => {
    await applyConfig();

    const output = await clayOutput(dir, 'state', 'show', 'local_file.a');

    expect(output).toContain('# local_file.a:');
    expect(output).toContain('resource "local_file" "a" {');
    expect(output).toContain('content = "hello"');
  });

  it('says the state has no resources once rm takes the last one out', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'rm', 'local_file.a');
    const output = await clayOutput(dir, 'state', 'list');

    expect(output).toContain(`No resources in ${path.join(dir, 'clay.state.json')}`);
  });

  it('says where state list looked when there is no state file', async () => {
    const output = await clayOutput(dir, 'state', 'list');

    expect(output).toContain(`No state found at ${path.join(dir, 'clay.state.json')}`);
  });

  it('holds a character past U+FFFF that shows nothing as it was written, in a value and in a key', async () => {
    const scotland = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';
    await fs.writeFile(path.join(dir, 'main.clay'), `resource "null_resource" "r" {\n  for_each = { "${scotland}" = "${scotland}" }\n  triggers = { v = each.value }\n}\n`, 'utf8');

    await clayOutput(dir, 'apply', '--yes');

    await clayOutput(dir, 'plan', '--detailed-exitcode');
    const { resources } = await stored();
    expect(Object.values(resources)).toMatchObject([{ key: scotland, attributes: { triggers: { v: scotland } } }]);
  });

  describe.each([
    ['a zero-width space', '\u200B'],
    ['a character past U+FFFF', '\u{E0067}'],
  ])('an address whose key is %s, as state list prints it', (_, key) => {
    it('is taken by a moved block', async () => {
      await run(keyed('r', key));
      const listed = await clayOutput(dir, 'state', 'list');
      const to = listed.replace('.r[', '.s[');

      await fs.writeFile(path.join(dir, 'main.clay'), `${keyed('s', key)}moved {\n  from = ${listed}  to   = ${to}}\n`, 'utf8');

      expect(await clayOutput(dir, 'apply', '--yes')).toContain('0 added, 0 changed, 0 destroyed');
      expect(await clayOutput(dir, 'state', 'list')).toBe(to);
    });

    it('is taken by an import block', async () => {
      const file = path.join(dir, 'a.txt');
      const config = `resource "local_file" "r" {\n  for_each = { "${key}" = "x" }\n  path     = "${file}"\n  content  = each.value\n}\n`;
      await run(config);
      const listed = await clayOutput(dir, 'state', 'list');
      await clayOutput(dir, 'state', 'rm', listed.trim());

      await fs.writeFile(path.join(dir, 'main.clay'), `${config}import {\n  to = ${listed}  id = "${file}"\n}\n`, 'utf8');

      expect(await clayOutput(dir, 'apply', '--yes')).toContain('0 added, 0 changed, 0 destroyed');
      expect(await clayOutput(dir, 'state', 'list')).toBe(listed);
    });
  });

  it('exits 1 and unlocks when rm names a resource the state does not hold', async () => {
    await applyConfig();
    const before = await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8');

    const { code, stderr } = await failureIn(dir, 'state', 'rm', 'local_file.missing');

    expect(code).toBe(1);
    expect(stderr).toContain('Resource not found in state: local_file.missing');
    expect(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')).toBe(before);
    await expect(fs.access(path.join(dir, 'clay.state.json.lock'))).rejects.toThrow();
  });

  it('forgets every resource rm names in one write, a repeated one once, and what depended on them', async () => {
    await run(
      'resource "null_resource" "r" {\n  count = 2\n}\nresource "null_resource" "s" {}\nresource "null_resource" "after" {\n  triggers = { r = join(",", null_resource.r[*].id), s = null_resource.s.id }\n}\n'
    );
    const before = await stored();

    const output = await clayOutput(dir, 'state', 'rm', 'null_resource.r[1]', 'null_resource.s', 'null_resource.r[0]', 'null_resource.r[1]');

    expect(output).toBe('Removing null_resource.r[1]...\nRemoving null_resource.s...\nRemoving null_resource.r[0]...\nSuccessfully removed 3 resources.\n');
    const after = await stored();
    expect(Object.keys(after.resources)).toEqual(['null_resource.after']);
    expect(before.resources['null_resource.after'].dependencies).toEqual(['null_resource.r', 'null_resource.s']);
    expect(after.resources['null_resource.after'].dependencies ?? []).toEqual([]);
    expect(after.serial).toBe(before.serial + 1);
  });

  it('removes nothing where the state does not hold every resource rm names, and names each it does not', async () => {
    await applyConfig();
    const before = await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8');

    const { code, stdout, stderr } = await failureIn(dir, 'state', 'rm', 'local_file.a', 'local_file.b', 'local_file.c');

    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe('Error removing resource: Resources not found in state: local_file.b, local_file.c. Nothing was removed.\n');
    expect(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')).toBe(before);
  });

  it('exits 1 naming the run that holds the lock, and leaves its lock', async () => {
    await applyConfig();
    await new StateManager(new LocalBackend(dir)).lock('apply');

    const { code, stderr } = await failureIn(dir, 'state', 'rm', 'local_file.a');

    expect(code).toBe(1);
    expect(stderr).toContain(`State is locked by apply of ${os.userInfo().username} on ${os.hostname()}, pid ${process.pid}`);
    const { resources } = await stored();
    expect(Object.keys(resources)).toEqual(['local_file.a']);
    expect(JSON.parse(await fs.readFile(path.join(dir, 'clay.state.json.lock'), 'utf8'))).toMatchObject({ operation: 'apply' });
  });

  it('keeps the outputs when rm takes a resource out', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'rm', 'local_file.a');

    const state = await new LocalBackend(dir).read();
    expect(state.outputs).toEqual({ file: { value: path.join(dir, 'a.txt'), type: types.string } });
  });

  it('keeps the outputs when mv renames a resource', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'local_file.b');

    const state = await new LocalBackend(dir).read();
    expect(state.outputs).toEqual({ file: { value: path.join(dir, 'a.txt'), type: types.string } });
  });

  it('moves the whole entry with mv, so a later delete finds it', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'local_file.renamed');

    const moved = await stored();
    expect(moved.resources['local_file.renamed']).toMatchObject({ resourceType: 'local_file', name: 'renamed', modulePath: [] });

    // The configuration drops the resource; the delete must find the moved entry.
    await run('');
    const emptied = await stored();
    expect(emptied.resources).toEqual({});
    await expect(fs.access(path.join(dir, 'a.txt'))).rejects.toThrow();
  });

  it('moves a resource to an instance key with mv, so show and a later delete find it by that key', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'local_file.a["x.y"]');
    const output = await clayOutput(dir, 'state', 'show', 'local_file.a["x.y"]');

    const moved = await stored();
    expect(moved.resources['local_file.a["x.y"]']).toMatchObject({ name: 'a', key: 'x.y' });
    expect(output).toContain('# local_file.a["x.y"]:');

    await run('');
    const emptied = await stored();
    expect(emptied.resources).toEqual({});
    await expect(fs.access(path.join(dir, 'a.txt'))).rejects.toThrow();
  });

  it('takes the instance key off with mv', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'local_file.a[0]');
    await clayOutput(dir, 'state', 'mv', 'local_file.a[0]', 'local_file.a');

    const state = await stored();
    expect(state.resources).toEqual({ 'local_file.a': expect.not.objectContaining({ key: expect.anything() }) });
  });

  it('moves a resource into a module with mv', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'module.m.local_file.a');

    const state = await stored();
    expect(state.resources['module.m.local_file.a']).toMatchObject({ name: 'a', modulePath: [{ name: 'm' }] });
  });

  // The key is read back from the file, where it must become a plain number again.
  it('moves a resource into an instance of a module with mv, so show and a later delete find it by that key', async () => {
    await applyConfig();

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'module.m[0].local_file.a');
    const output = await clayOutput(dir, 'state', 'show', 'module.m[0].local_file.a');

    const moved = await stored();
    expect(moved.resources['module.m[0].local_file.a']).toMatchObject({ name: 'a', modulePath: [{ name: 'm', key: 0 }] });
    expect(output).toContain('# module.m[0].local_file.a:');

    await run('');
    const emptied = await stored();
    expect(emptied.resources).toEqual({});
    await expect(fs.access(path.join(dir, 'a.txt'))).rejects.toThrow();
  });

  it('renames what other resources read from when mv moves one', async () => {
    await run(chained());

    await clayOutput(dir, 'state', 'mv', 'local_file.a', 'local_file.first');

    const state = await stored();
    expect(state.resources['local_file.b'].dependencies).toEqual(['local_file.first']);
  });

  it('forgets what other resources read from it when rm takes one out', async () => {
    await run(chained());

    await clayOutput(dir, 'state', 'rm', 'local_file.a');

    const state = await stored();
    expect(state.resources['local_file.b'].dependencies).toEqual([]);
  });

  it.each([
    ['renames', 'mv', ['local_file.a', 'local_file.first'], ['local_file.first']],
    ['forgets', 'rm', ['local_file.a'], []],
  ])('%s what a deposed object reads from with %s', async (_, command, addresses, dependencies) => {
    await run(chained());
    const state = await stored();
    assert(isWritten(state));
    state.deposed = { 'local_file.b': [{ attributes: state.resources['local_file.b'].attributes, dependencies: ['local_file.a'] }] };
    await new LocalBackend(dir).write(state);

    await clayOutput(dir, 'state', command, ...addresses);

    const after = await stored();
    expect(after.deposed?.['local_file.b'][0].dependencies).toEqual(dependencies);
  });

  it.each(['show', 'rm'])('refuses an address with an empty part, for %s', async (command) => {
    await applyConfig();

    const output = await refusalIn(dir, 'state', command, 'local_file.');

    const state = await stored();

    expect(output).toContain('Invalid address "local_file.": a part of it is empty');
    expect(Object.keys(state.resources)).toEqual(['local_file.a']);
  });

  it.each(['show', 'rm'])('refuses a name every object has, rather than reading one off the prototype, for %s', async (command) => {
    await applyConfig();
    const before = await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8');

    const { stdout, stderr } = await failureIn(dir, 'state', command, 'constructor');

    expect(stderr).toContain('Invalid address "constructor": an address ends with a type and a name');
    expect(stdout).toBe('');
    expect(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')).toBe(before);
  });

  it.each([
    ['a source', ['constructor', 'local_file.z'], 'Invalid address "constructor": an address ends with a type and a name'],
    ['a destination', ['local_file.a', 'constructor'], 'Invalid address "constructor": an address ends with a type and a name'],
  ])('refuses %s that is a name every object has, for mv', async (_, addresses, message) => {
    await applyConfig();

    const output = await refusalIn(dir, 'state', 'mv', ...addresses);

    const state = await stored();
    expect(output).toContain(message);
    expect(Object.keys(state.resources)).toEqual(['local_file.a']);
  });

  it('refuses an mv to a name no configuration can spell, and leaves the state as it was', async () => {
    await applyConfig();
    const before = await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8');

    const { code, stderr } = await failureIn(dir, 'state', 'mv', 'local_file.a', 'local_file.has space');

    expect(code).toBe(1);
    expect(stderr).toContain('Invalid address "local_file.has space": "has space" is not a name');
    expect(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')).toBe(before);
  });

  it('refuses an mv that changes the type', async () => {
    await applyConfig();
    const before = await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8');

    const output = await refusalIn(dir, 'state', 'mv', 'local_file.a', 'random_string.a');

    expect(output).toContain('Cannot move local_file.a to random_string.a: the type changes');
    expect(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')).toBe(before);
  });

  it('refuses an mv to a resource the state already holds, and leaves the state as it was, unlocked', async () => {
    await run(chained());
    const before = await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8');

    const { code, stderr } = await failureIn(dir, 'state', 'mv', 'local_file.a', 'local_file.b');

    expect(code).toBe(1);
    expect(stderr).toContain('Destination resource already exists: local_file.b');
    expect(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')).toBe(before);
    await expect(fs.access(path.join(dir, 'clay.state.json.lock'))).rejects.toThrow();
  });

  it('exits 1 when show names a resource the state does not hold', async () => {
    await applyConfig();

    const { code, stderr } = await failureIn(dir, 'state', 'show', 'local_file.missing');

    expect(code).toBe(1);
    expect(stderr).toContain('Resource not found: local_file.missing');
  });

  it('reads what the engine wrote for output', async () => {
    await applyConfig();

    const output = await clayOutput(dir, 'output', '--json');

    expect(JSON.parse(output)).toEqual({ file: { value: path.join(dir, 'a.txt'), type: { kind: 'string' } } });
  });

  it('does not take a variable for an output', async () => {
    const onlyAVariable = 'variable "greeting" { default = "hi" }';
    const engine = orchestratorIn(dir, localProvider(kit, { root: dir }));
    for await (const event of start(engine, onlyAVariable)) if (event.type === 'failed') throw event.error;

    const output = await clayOutput(dir, 'output');

    expect(output).toContain('No outputs found');
  });

  it('says where output looked when there is no state file', async () => {
    const output = await clayOutput(dir, 'output');

    expect(output).toContain(`No state found at ${path.join(dir, 'clay.state.json')}`);
  });
});
