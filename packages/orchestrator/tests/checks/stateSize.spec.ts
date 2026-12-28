import { Address, emptyState, Output, State } from '@clay/core';
import { types } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { checkStateSize } from '../../src/checks/stateSize';

const text = (megabytes: number) => 'x'.repeat(megabytes * 1024 * 1024);

/** Null resources r0, r1 and on, each with a text of so many megabytes. */
const desired = (...sizes: number[]) => sizes.map((size, at) => ({ address: Address.parse(`null_resource.r${at}`), after: { id: text(size) } }));

const holding = (...sizes: number[]): State => ({
  ...emptyState(),
  resources: Object.fromEntries(sizes.map((size, at) => [`null_resource.r${at}`, { resourceType: 'null_resource', name: `r${at}`, attributes: { id: text(size) } }])),
});

const output = (size: number): Record<string, Output> => ({ o: { value: text(size), type: types.string } });

describe('the size of the state a plan leaves', () => {
  it('is refused past 256 MB, with the three largest named', () => {
    expect(() => checkStateSize(desired(50, 63, 40, 60, 55), {}, [emptyState()])).toThrow(
      /^The state would hold about 269 MB, and Clay keeps at most 256 MB\. The largest: null_resource\.r1 \(64 MB\), null_resource\.r3 \(61 MB\), null_resource\.r4 \(56 MB\)$/
    );
  });

  it('is taken up to 256 MB', () => {
    expect(() => checkStateSize(desired(63, 63, 63, 63), {}, [emptyState()])).not.toThrow();
  });

  it('counts the outputs', () => {
    expect(() => checkStateSize(desired(63, 63, 63, 60), output(10), [emptyState()])).toThrow('The state would hold about 260 MB');
  });

  it.each([
    ['a smaller state', desired(63, 63, 63, 63, 50), holding(63, 63, 63, 63, 63)],
    ['the same state', desired(63, 63, 63, 63, 63), holding(63, 63, 63, 63, 63)],
    ['one smaller by its outputs', desired(63, 63, 63, 63, 63), { ...holding(63, 63, 63, 63, 62), outputs: output(2) }],
    ['one smaller by a deposed object', desired(63, 63, 63, 63, 63), { ...holding(63, 63, 63, 63, 62), deposed: { 'null_resource.r0': [{ attributes: { id: text(2) } }] } }],
  ])('is not refused for %s, so one too large can be made smaller', (_, wanted, held) => {
    expect(() => checkStateSize(wanted, {}, [held])).not.toThrow();
  });

  it.each([
    ['makes again an object gone since the last run', [holding(63, 63, 63, 63, 63), holding(63, 63, 63, 63)]],
    ['keeps an object that grew since the last run', [holding(63, 63, 63, 63, 60), holding(63, 63, 63, 63, 63)]],
  ])('is not refused where the plan %s', (_, held) => {
    expect(() => checkStateSize(desired(63, 63, 63, 63, 63), {}, held)).not.toThrow();
  });

  it('is refused where one too large grows', () => {
    expect(() => checkStateSize(desired(63, 63, 63, 63, 63), {}, [holding(63, 63, 63, 63, 60)])).toThrow('The state would hold about 316 MB');
  });

  it('names none where many small ones make it', () => {
    const id = text(1).slice(100);
    const many = Array.from({ length: 300 }, (_, at) => ({ address: Address.parse(`null_resource.r${at}`), after: { id } }));

    expect(() => checkStateSize(many, {}, [emptyState()])).toThrow(/^The state would hold about 300 MB, and Clay keeps at most 256 MB$/);
  });
});
