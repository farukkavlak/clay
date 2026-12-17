import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, failureIn } from '../helpers';

// A link to itself exists but cannot be opened, which differs from a missing file.
describe('a file that is there but cannot be opened', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'clay-unreadable-')));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['plan', [], 'Planning failed:'],
    ['validate', [], 'Validation failed:'],
    ['apply', ['--yes'], 'Apply failed:'],
  ])('is a configuration %s says it cannot read, not one it cannot find', async (command, options, prefix) => {
    await fs.symlink('main.clay', path.join(dir, 'main.clay'));

    const { stdout, stderr } = await failureIn(dir, command, ...options);

    expect(stderr).toContain(prefix);
    expect(stderr).toContain('ELOOP');
    expect(stdout + stderr).not.toContain('not found');
  });

  it('is a module source plan says it cannot read, not one it cannot find', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.symlink('main.clay', path.join(dir, 'm', 'main.clay'));
    await fs.writeFile(path.join(dir, 'main.clay'), 'module "m" { source = "./m" }', 'utf8');

    const { stdout, stderr } = await failureIn(dir, 'plan');

    expect(stderr).toContain('Planning failed:');
    expect(stderr).toContain('ELOOP');
    expect(stdout + stderr).not.toContain('not found');
  });

  it('leaves a state file that is not there called missing, as before', async () => {
    expect(await clayOutput(dir, 'output')).toContain(`No state found at ${path.join(dir, 'clay.state.json')}`);
  });

  it('is a state file output says it cannot read, not one it cannot find', async () => {
    await fs.symlink('clay.state.json', path.join(dir, 'clay.state.json'));

    const { stdout, stderr } = await failureIn(dir, 'output');

    expect(stderr).toContain('Error reading outputs:');
    expect(stderr).toContain('ELOOP');
    expect(stdout + stderr).not.toContain('No state found');
  });
});
