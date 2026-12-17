import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { types } from '@clay/provider';
import { PLAN_FILE_VERSION, serializePlan } from '@clay/planner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { failureIn } from '../helpers';

describe('a plan file that cannot be read', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-broken-plan-'));
  });

  afterEach(async () => {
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

    const { code, stdout, stderr } = await failureIn(dir, 'apply', 'tfplan.json');

    expect(stderr).toContain(reason);
    expect(stderr).toContain('Run `clay plan --out <file>` again');
    expect(stdout + stderr).not.toContain('JSON at position');
    expect(code).toBe(1);
  });

  it('says which data source address is wrong before it shows the plan', async () => {
    const plan = { serial: 0, actions: [], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: {}, dataSources: {}, readAtApply: ['data.local_file'] };
    await fs.writeFile(path.join(dir, 'tfplan.json'), serializePlan(plan, { 'main.clay': '' }, 'default'), 'utf8');

    const { code, stdout, stderr } = await failureIn(dir, 'apply', 'tfplan.json');

    expect(stderr).toContain('tfplan.json is not a plan file: "data.local_file" is not a data source: a data source is named data, its type and its name');
    expect(stderr).toContain('Run `clay plan --out <file>` again');
    expect(stdout + stderr).not.toContain('will be read during apply');
    expect(code).toBe(1);
  });

  // The plan is otherwise whole, so only the address check refuses it.
  it('refuses an action at an address no configuration can spell before it shows the plan', async () => {
    const action = { type: 'DELETE' as const, resourceType: 'local_file', name: 'has space', modulePath: [] };
    const plan = { serial: 0, actions: [action], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: { local_file: {} }, dataSources: {}, readAtApply: [] };
    await fs.writeFile(path.join(dir, 'tfplan.json'), serializePlan(plan, { 'main.clay': '' }, 'default'), 'utf8');

    const { code, stdout, stderr } = await failureIn(dir, 'apply', 'tfplan.json');

    expect(stderr).toContain('tfplan.json is not a plan file: action 1 is at local_file.has space, which no configuration can spell');
    expect(stdout + stderr).not.toContain('will be destroyed');
    expect(code).toBe(1);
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

    const { code, stderr } = await failureIn(dir, 'apply', 'tfplan.json');

    expect(stderr).toContain(`tfplan.json is not a plan file: the field ${field} of action 1 (local_file.a) is not what Clay writes`);
    expect(code).toBe(1);
  });

  it('says which data source name no configuration can spell', async () => {
    const plan = { serial: 0, actions: [], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: {}, dataSources: {}, readAtApply: ['data.local_file.a b'] };
    await fs.writeFile(path.join(dir, 'tfplan.json'), serializePlan(plan, { 'main.clay': '' }, 'default'), 'utf8');

    const { code, stderr } = await failureIn(dir, 'apply', 'tfplan.json');

    expect(stderr).toContain('"data.local_file.a b" is not a data source: "a b" is not a name');
    expect(code).toBe(1);
  });

  it.each([
    ['a timestamp Clay never writes', { timestamp: 'now\u001B[2J' }],
    ['an output no configuration can declare', { outputs: { ['o\u001B[2J']: { new: { type: types.string, value: 'v' } } } }],
  ])('refuses %s before it shows the plan', async (_, change) => {
    const plan = { serial: 0, actions: [], outputs: {}, prevRun: {}, prior: {}, imported: {}, schemas: {}, dataSources: {}, readAtApply: [] };
    const file: unknown = { ...JSON.parse(serializePlan(plan, { 'main.clay': '' }, 'default')), ...change };
    await fs.writeFile(path.join(dir, 'tfplan.json'), JSON.stringify(file), 'utf8');

    const { code, stdout, stderr } = await failureIn(dir, 'apply', 'tfplan.json');

    expect(stderr).toContain('tfplan.json is not a plan file');
    expect(stdout + stderr).not.toContain('Plan created');
    expect(code).toBe(1);
  });

  // "Plan again" does not help with a missing file, so this error says only what is wrong.
  it('says a plan file it cannot find is not there, rather than reporting an open that failed', async () => {
    const { code, stdout, stderr } = await failureIn(dir, 'apply', 'nosuch.json');

    expect(stderr).toMatch(/^Apply failed: nosuch\.json not found$/m);
    expect(stdout + stderr).not.toContain('ENOENT');
    expect(stdout + stderr).not.toContain('Run `clay plan');
    expect(code).toBe(1);
  });
});
