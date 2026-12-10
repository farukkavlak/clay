import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { types } from '@clay/provider';
import { PLAN_FILE_VERSION, serializePlan } from '@clay/planner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApplyCommand } from '../../../src/commands/apply';

describe('a plan file that cannot be read', () => {
  let dir: string;
  let cwd: string;
  let printed: string[];
  let exitCodes: number[];

  const applyWith = async (planFile: string) => {
    await createApplyCommand().parseAsync(['node', 'clay', planFile]);

    return printed.join('\n');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-broken-plan-'));
    cwd = process.cwd();
    process.chdir(dir);
    printed = [];
    const record = (...args: unknown[]) => printed.push(args.join(' '));
    vi.spyOn(console, 'log').mockImplementation(record);
    vi.spyOn(console, 'error').mockImplementation(record);
    exitCodes = [];
    // The command exits the process when it fails, which would take the test runner with it.
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => void exitCodes.push(code)) as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.chdir(cwd);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['text that is not json', '{oops', 'tfplan.json is not a plan file: the file is not JSON'],
    ['json of the wrong shape', JSON.stringify({ version: PLAN_FILE_VERSION, actions: [] }), 'tfplan.json is not a plan file'],
    [
      'a value nested deeper than any plan Clay writes',
      `{"version":${JSON.stringify(PLAN_FILE_VERSION)},"actions":${'['.repeat(20_000)}${']'.repeat(20_000)}}`,
      'tfplan.json is not a plan file: it is nested more than 500 levels deep',
    ],
    ['a plan another version wrote', '{"version":"4.0","actions":[]}', 'tfplan.json was written by another Clay, plan version 4.0'],
  ])('says what is wrong with %s, and what to do about it', async (_, content, reason) => {
    await fs.writeFile(path.join(dir, 'tfplan.json'), content, 'utf8');

    const output = await applyWith('tfplan.json');

    expect(output).toContain(reason);
    expect(output).toContain('Run `clay plan --out <file>` again');
    expect(output).not.toContain('JSON at position');
    expect(exitCodes).toEqual([1]);
  });

  it('says which data source address is wrong before it shows the plan', async () => {
    const plan = { serial: 0, actions: [], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: {}, dataSources: {}, readAtApply: ['data.local_file'] };
    await fs.writeFile(path.join(dir, 'tfplan.json'), serializePlan(plan, { 'main.clay': '' }, 'default'), 'utf8');

    const output = await applyWith('tfplan.json');

    expect(output).toContain('tfplan.json is not a plan file: "data.local_file" is not a data source: a data source is named data, its type and its name');
    expect(output).toContain('Run `clay plan --out <file>` again');
    expect(output).not.toContain('will be read during apply');
    expect(exitCodes).toEqual([1]);
  });

  // The plan is otherwise whole, so only the address check refuses it.
  it('refuses an action at an address no configuration can spell before it shows the plan', async () => {
    const action = { type: 'DELETE' as const, resourceType: 'local_file', name: 'has space', modulePath: [] };
    const plan = { serial: 0, actions: [action], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: { local_file: {} }, dataSources: {}, readAtApply: [] };
    await fs.writeFile(path.join(dir, 'tfplan.json'), serializePlan(plan, { 'main.clay': '' }, 'default'), 'utf8');

    const output = await applyWith('tfplan.json');

    expect(output).toContain('tfplan.json is not a plan file: action 1 is at local_file.has space, which no configuration can spell');
    expect(output).not.toContain('will be destroyed');
    expect(exitCodes).toEqual([1]);
  });

  it.each([
    ['a sensitive mark with a marker before its last step, where it would hide nothing', { sensitive: [[-3, 'content']] }, 'sensitive'],
    ['an exact mark after every item, where it names no key', { sensitive: [['content', -1, -4]] }, 'sensitive'],
    ['an ignored path with a place before the first', { type: 'UPDATE', planned: {}, after: {}, ignored: [['content', -1]] }, 'ignored'],
  ])('refuses %s before it shows the plan', async (_, change, field) => {
    const action = { type: 'NO_OP' as const, resourceType: 'local_file', name: 'a', modulePath: [] };
    const plan = { serial: 0, actions: [action], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: { local_file: {} }, dataSources: {}, readAtApply: [] };
    const file = JSON.parse(serializePlan(plan, { 'main.clay': '' }, 'default')) as { actions: Record<string, unknown>[] };
    Object.assign(file.actions[0], change);
    await fs.writeFile(path.join(dir, 'tfplan.json'), JSON.stringify(file), 'utf8');

    const output = await applyWith('tfplan.json');

    expect(output).toContain(`tfplan.json is not a plan file: the field ${field} of action 1 (local_file.a) is not what Clay writes`);
    expect(exitCodes).toEqual([1]);
  });

  it('says which data source name no configuration can spell', async () => {
    const plan = { serial: 0, actions: [], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: {}, dataSources: {}, readAtApply: ['data.local_file.a b'] };
    await fs.writeFile(path.join(dir, 'tfplan.json'), serializePlan(plan, { 'main.clay': '' }, 'default'), 'utf8');

    const output = await applyWith('tfplan.json');

    expect(output).toContain('"data.local_file.a b" is not a data source: "a b" is not a name');
    expect(exitCodes).toEqual([1]);
  });

  it.each([
    ['a timestamp Clay never writes', { timestamp: 'now\u001B[2J' }],
    ['an output no configuration can declare', { outputs: { ['o\u001B[2J']: { new: { type: types.string, value: 'v' } } } }],
  ])('refuses %s before it shows the plan', async (_, change) => {
    const plan = { serial: 0, actions: [], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: {}, dataSources: {}, readAtApply: [] };
    const file: unknown = { ...JSON.parse(serializePlan(plan, { 'main.clay': '' }, 'default')), ...change };
    await fs.writeFile(path.join(dir, 'tfplan.json'), JSON.stringify(file), 'utf8');

    const output = await applyWith('tfplan.json');

    expect(output).toContain('tfplan.json is not a plan file');
    expect(output).not.toContain('Plan created');
    expect(exitCodes).toEqual([1]);
  });

  // "Plan again" does not help with a missing file, so this error says only what is wrong.
  it('says a plan file it cannot find is not there, rather than reporting an open that failed', async () => {
    const output = await applyWith('nosuch.json');

    expect(output).toMatch(/^Apply failed: nosuch\.json not found$/m);
    expect(output).not.toContain('ENOENT');
    expect(output).not.toContain('Run `clay plan');
    expect(exitCodes).toEqual([1]);
  });
});
