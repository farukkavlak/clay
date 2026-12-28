import { emptyState, State, WrittenState } from '@clay/core';
import { LocalBackend, serializeState } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HttpStateServer } from '../../../../../tests/httpStateServer';
import { clayOutput, failureIn } from '../helpers';

/** A state of one lineage, unless `more` names another, that holds a null resource for each name. */
const stateOf = (serial: number, names: string[], more: Partial<State> = {}): WrittenState => ({
  ...emptyState(),
  serial,
  lineage: 'one',
  resources: Object.fromEntries(names.map((name) => [`null_resource.${name}`, { resourceType: 'null_resource', name, attributes: { id: name } }])),
  ...more,
});

describe('clay state push', () => {
  let dir: string;

  const file = (name: string) => path.join(dir, name);
  const hold = (state: WrittenState) => new LocalBackend(dir).write(state);
  const held = () => new LocalBackend(dir).read();
  const save = (state: State) => fs.writeFile(file('saved.json'), serializeState(state), 'utf8');

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-state-push-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['made from the state here', 3],
    ['later than the state here', 5],
  ])('writes a state %s, one serial further, and keeps the file', async (_, serial) => {
    await hold(stateOf(3, ['a']));
    await save(stateOf(serial, ['a', 'b']));

    expect(await clayOutput(dir, 'state', 'push', 'saved.json')).toBe('Successfully pushed saved.json.\n');

    expect(await held()).toEqual(stateOf(serial + 1, ['a', 'b']));
    await expect(fs.access(file('saved.json'))).resolves.toBeUndefined();
    await expect(fs.access(file('clay.state.json.lock'))).rejects.toThrow('ENOENT');
  });

  it('refuses a state older than the one here, and names both serials', async () => {
    await hold(stateOf(4, ['a', 'b']));
    await save(stateOf(3, ['a']));

    const { code, stderr } = await failureIn(dir, 'state', 'push', 'saved.json');

    expect(code).toBe(1);
    expect(stderr).toBe('Error pushing state: The state was written after saved.json was made: its serial is 4, and the one in saved.json is 3. Pushing it would undo that\n');
    expect(await held()).toEqual(stateOf(4, ['a', 'b']));
  });

  // A write whose answer was lost is there, at a serial the file does not have.
  it('writes nothing where the state here holds the same at a later serial', async () => {
    await hold(stateOf(4, ['a']));
    await save(stateOf(3, ['a']));

    expect(await clayOutput(dir, 'state', 'push', 'saved.json')).toBe('The state already holds what is in saved.json.\n');

    expect(await held()).toEqual(stateOf(4, ['a']));
  });

  it.each([
    ['resources', stateOf(1, ['a'], { lineage: 'other' })],
    ['deposed objects alone', stateOf(1, [], { lineage: 'other', deposed: { 'null_resource.a': [{ attributes: { id: 'a' } }] } })],
  ])('refuses to replace another state that holds %s', async (_, there) => {
    await hold(there);
    await save(stateOf(9, ['b']));

    const { code, stderr } = await failureIn(dir, 'state', 'push', 'saved.json');

    expect(code).toBe(1);
    expect(stderr).toBe('Error pushing state: saved.json is another state than the one here, which it would replace\n');
    expect(await held()).toEqual(there);
  });

  it.each([
    ['no state is', async () => {}],
    ['init has just made an empty one', () => clayOutput(dir, 'init')],
  ])('writes a state where %s', async (_, before: () => Promise<unknown>) => {
    await before();
    await save(stateOf(3, ['a']));

    await clayOutput(dir, 'state', 'push', 'saved.json');

    expect(await held()).toEqual(stateOf(4, ['a']));
  });

  it.each([
    ['is missing', async () => {}, 'saved.json not found'],
    ['is not a state', () => fs.writeFile(file('saved.json'), '{', 'utf8'), 'saved.json is not valid state: it is not JSON'],
    ['is not text', () => fs.writeFile(file('saved.json'), Buffer.from([0xff])), 'saved.json line 1 is not UTF-8'],
  ])('refuses a file that %s, and leaves the state as it was', async (_, before: () => Promise<unknown>, message) => {
    await hold(stateOf(3, ['a']));
    await before();

    const { code, stderr } = await failureIn(dir, 'state', 'push', 'saved.json');

    expect(code).toBe(1);
    expect(stderr).toContain(`Error pushing state: ${message}`);
    expect(await held()).toEqual(stateOf(3, ['a']));
  });

  it('refuses an empty file name', async () => {
    const { code, stderr } = await failureIn(dir, 'state', 'push', '');

    expect(code).toBe(1);
    expect(stderr).toContain('file is a file name, not empty');
  });

  it('puts back on a server what `state pull` printed', async () => {
    const server = await HttpStateServer.start();
    try {
      const config = `clay {\n  backend "http" {\n    address      = "${server.url}/state"\n    lock_address = "${server.url}/lock"\n  }\n}\nresource "null_resource" "a" {}\n`;
      await fs.writeFile(file('main.clay'), config, 'utf8');
      await clayOutput(dir, 'init');
      await clayOutput(dir, 'apply', '--yes');
      await fs.writeFile(file('saved.json'), await clayOutput(dir, 'state', 'pull'), 'utf8');
      server.state = undefined;

      await clayOutput(dir, 'state', 'push', 'saved.json');

      expect(await clayOutput(dir, 'state', 'list')).toBe('null_resource.a\n');
    } finally {
      await server.stop();
    }
  });
});
