import { Resource, State, STATE_VERSION } from '@clay/core';
import { PlanAction } from '@clay/planner';
import { describe, expect, it } from 'vitest';

import { checkActedOnce, checkActionsHeld } from '../../src/run/savedPlanChecks';

const AT = { resourceType: 'rec', name: 'a' };
const HELD: Resource = { ...AT, attributes: {} };

const stateOf = (parts: Partial<State>): State => ({ version: STATE_VERSION, serial: 0, resources: {}, ...parts });
const empty = stateOf({});
const current = stateOf({ resources: { 'rec.a': HELD } });
const deposed = stateOf({ deposed: { 'rec.a': [{ attributes: {} }] } });

describe('checkActedOnce', () => {
  const create: PlanAction = { ...AT, type: 'CREATE' };
  const left: PlanAction = { ...AT, type: 'DELETE', deposed: true };

  it('takes one action for an object beside one for what a replace left there, and one for each instance', () => {
    expect(() => checkActedOnce([create, left, { ...create, key: 0 }, { ...create, key: '0' }])).not.toThrow();
  });

  it.each([
    ['an object', [create, { ...create, type: 'DELETE' as const }], 'rec.a'],
    ['a deposed object', [left, create, left], 'a deposed object of rec.a'],
  ])('refuses two actions for %s', (_, actions, object) => {
    expect(() => checkActedOnce(actions)).toThrow(`The saved plan has two actions for ${object}. Plan again.`);
  });
});

describe('checkActionsHeld', () => {
  it.each<[string, Partial<PlanAction>, State, State, string]>([
    ['a create', { type: 'CREATE' }, empty, current, 'creates rec.a, which the state already holds'],
    ['an import', { type: 'NO_OP', importedFrom: 'x' }, empty, current, 'imports rec.a, which the state already holds'],
    ['an update', { type: 'UPDATE' }, current, deposed, 'updates rec.a, which the state does not hold'],
    ['a replace', { type: 'REPLACE' }, current, deposed, 'replaces rec.a, which the state does not hold'],
    ['a delete', { type: 'DELETE' }, current, deposed, 'destroys rec.a, which the state does not hold'],
    ['a no-op', { type: 'NO_OP' }, current, deposed, 'keeps rec.a, which the state does not hold'],
    ['a delete of a deposed object', { type: 'DELETE', deposed: true }, deposed, current, 'destroys a deposed object of rec.a, which the state does not hold'],
  ])('holds %s to what the state has at its address', (_, action, right, wrong, problem) => {
    const actions = [{ ...AT, ...action } as PlanAction];

    expect(() => checkActionsHeld(actions, right)).not.toThrow();
    expect(() => checkActionsHeld(actions, wrong)).toThrow(`The saved plan ${problem}. Plan again.`);
  });
});
