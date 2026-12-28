import { emptyState, WrittenState } from '@clay/core';
import { LocalBackend, serializeState } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, failureIn, refusalIn, runIn, startIn } from '../helpers';

const UNSAVED = 'clay.state.json.unsaved';
const DEV_UNSAVED = 'clay.state.json.dev.unsaved';
const refused = (name: string, workspace: string) =>
  `${name} holds what an earlier run changed and could not save. To put it back, run clay state push ${name} with CLAY_WORKSPACE=${workspace}, or remove the file to forget those changes`;

const stateOf = (serial: number, ...names: string[]): WrittenState => ({
  ...emptyState(),
  serial,
  lineage: 'one',
  resources: Object.fromEntries(names.map((name) => [`null_resource.${name}`, { resourceType: 'null_resource', name, attributes: { id: name } }])),
});

describe('a state an earlier run could not save', () => {
  let dir: string;

  const file = (name: string) => path.join(dir, name);
  const exists = (name: string) =>
    fs.access(file(name)).then(
      () => true,
      () => false
    );
  const save = (name: string, state: WrittenState) => fs.writeFile(file(name), serializeState(state), 'utf8');
  const held = () => new LocalBackend(dir).read();

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unsaved-refused-'));
    await fs.writeFile(file('main.clay'), 'resource "null_resource" "b" {}\n', 'utf8');
    await new LocalBackend(dir).write(stateOf(3, 'a'));
    await clayOutput(dir, 'plan', '--out', 'saved.plan');
    await save('other.json', stateOf(9, 'c'));
    await save(UNSAVED, stateOf(4, 'a', 'b'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    [['plan']],
    [['apply', '--yes']],
    [['apply', '--yes', 'saved.plan']],
    [['destroy', '--yes']],
    [['state', 'mv', 'null_resource.a', 'null_resource.c']],
    [['state', 'rm', 'null_resource.a']],
    [['state', 'push', 'other.json']],
  ])('stops %j, which leaves both states and no lock', async (args) => {
    const { code, stderr } = await failureIn(dir, ...args);

    expect(code).toBe(1);
    expect(stderr).toContain(refused(UNSAVED, 'default'));
    expect(await held()).toEqual(stateOf(3, 'a'));
    expect(await exists(UNSAVED)).toBe(true);
    expect(await exists('clay.state.json.lock')).toBe(false);
  });

  it('is put back by state push, which removes the file and lets the next plan run', async () => {
    await clayOutput(dir, 'state', 'push', path.join(dir, UNSAVED));

    expect(await held()).toEqual(stateOf(5, 'a', 'b'));
    expect(await exists(UNSAVED)).toBe(false);
    expect(await clayOutput(dir, 'plan')).toContain('null_resource.a will be destroyed');
  });

  it('is removed by a push that finds it in the state already', async () => {
    await save(UNSAVED, stateOf(3, 'a'));

    expect(await clayOutput(dir, 'state', 'push', UNSAVED)).toBe(`The state already holds what is in ${UNSAVED}.\n`);

    expect(await exists(UNSAVED)).toBe(false);
  });

  it('stays where the push is refused', async () => {
    await save(UNSAVED, stateOf(2, 'b'));

    await failureIn(dir, 'state', 'push', UNSAVED);

    expect(await exists(UNSAVED)).toBe(true);
  });

  it('is read by push once it has the lock, as the run it waited for may have written it again', async () => {
    await fs.writeFile(file('clay.state.json.lock'), JSON.stringify({ id: 'x', operation: 'apply', who: 'me', created: new Date().toISOString() }), 'utf8');
    const pushing = startIn(dir, ['state', 'push', UNSAVED, '--lock-timeout', '30']);
    await expect.poll(() => pushing.stderr(), { timeout: 10_000 }).toContain('for it to be released...');

    await save(UNSAVED, stateOf(4, 'a', 'b', 'c'));
    await fs.rm(file('clay.state.json.lock'));

    expect(await pushing.ended).toMatchObject({ code: 0 });
    expect(await held()).toEqual(stateOf(5, 'a', 'b', 'c'));
  });

  it('of another workspace stops nothing here', async () => {
    await fs.rename(file(UNSAVED), file(DEV_UNSAVED));

    expect(await runIn(dir, ['plan'])).toMatchObject({ code: 0 });
  });

  it.each([
    ['dev', UNSAVED, 'default'],
    ['default', DEV_UNSAVED, 'dev'],
  ])('is not pushed into workspace %s, though that holds nothing', async (here, name, of) => {
    await fs.rm(file(UNSAVED));
    await fs.rm(file('clay.state.json'));
    await clayOutput(dir, 'workspace', 'new', 'dev');
    await save(name, stateOf(4, 'b'));

    const { code, stderr } = await runIn(dir, ['state', 'push', name], { ...process.env, CLAY_WORKSPACE: here });

    expect(code).toBe(1);
    expect(stderr).toContain(`${name} is the unsaved state of workspace "${of}", and this is workspace "${here}"; run clay state push ${name} with CLAY_WORKSPACE=${of}`);
    expect(await exists(name)).toBe(true);
    expect(await exists('clay.state.json')).toBe(false);
  });

  it('stops the delete of its workspace, and goes with it on --force', async () => {
    await fs.rm(file(UNSAVED));
    await clayOutput(dir, 'workspace', 'new', 'dev');
    await clayOutput(dir, 'workspace', 'select', 'default');
    await save(DEV_UNSAVED, stateOf(4, 'b'));

    expect(await refusalIn(dir, 'workspace', 'delete', 'dev')).toContain(refused(DEV_UNSAVED, 'dev'));
    expect(await clayOutput(dir, 'workspace', 'list')).toBe('* default\n  dev\n');

    await clayOutput(dir, 'workspace', 'delete', 'dev', '--force');
    expect(await exists(DEV_UNSAVED)).toBe(false);
  });
});
