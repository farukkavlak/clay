import { describe, expect, it } from 'vitest';

import { checkFields, optional } from '../src';

const say = (problem: string): never => {
  throw new Error(problem);
};

describe('checkFields', () => {
  const fields = {
    name: (value: unknown) => typeof value === 'string',
    count: optional((value) => typeof value === 'number'),
    unit: (value: unknown, record: Record<string, unknown>) => value === undefined || record.count !== undefined,
  };
  const check = (value: unknown) => () => checkFields(value, fields, 'the thing', say);

  it('takes a record whose fields each hold what their check takes', () => {
    expect(check({ name: 'a', count: 1, unit: 'm' })).not.toThrow();
  });

  it('gives a check the field left out as undefined', () => {
    expect(check({ name: 'a' })).not.toThrow();
    expect(check({ count: 1 })).toThrow('the field name of the thing is not what Clay writes');
  });

  it('names the first field refused, in the order the checks are listed', () => {
    expect(check({ name: 1, count: 'x' })).toThrow('the field name of the thing is not what Clay writes');
    expect(check({ name: 'a', count: 'x' })).toThrow('the field count of the thing is not what Clay writes');
  });

  it('gives a check the whole record, for a field whose rule turns on another', () => {
    expect(check({ name: 'a', unit: 'm' })).toThrow('the field unit of the thing is not what Clay writes');
  });

  it('refuses what is not a record', () => {
    expect(check([])).toThrow('the thing is not a record');
  });
});
