import { kit, ProviderKit, types } from '@clay/provider';
import os from 'node:os';
import { describe, expect, it } from 'vitest';

import { localProvider } from '../src/index';

const MARK = Symbol('unknown of another copy');

class OtherNumber {
  toSafeInteger(): number {
    return 3;
  }
}

class OtherRefusal extends Error {}

/** A kit whose every value is told apart from the one this package's own import of `@clay/provider` gives. */
const other = {
  ...kit,
  UNKNOWN: MARK,
  isUnknown: (value: unknown) => value === MARK,
  ExactNumber: OtherNumber,
  Refusal: OtherRefusal,
  own: () => '/from-own',
  planFromSchema: () => ({ after: { id: MARK }, replace: [] }),
  types: { ...types, string: { kind: 'dynamic' } },
} as unknown as ProviderKit;

const local = () => localProvider(other, { root: os.tmpdir() });

const request = { prior: null, proposed: {}, config: {} };

describe('localProvider', () => {
  it('tells an unknown value by the kit it is given', async () => {
    await expect(local().validate('random_string', { length: MARK })).resolves.toBeUndefined();
    await expect(local().validate('random_string', { length: kit.UNKNOWN })).rejects.toThrow('random_string requires "length" attribute');
  });

  it('refuses with the Refusal of the kit it is given', async () => {
    await expect(local().validate('local_file', { path: '' })).rejects.toBeInstanceOf(OtherRefusal);
  });

  it('tells a number by the kit it is given', async () => {
    const { result } = await local().create('random_string', { config: {}, planned: { length: new OtherNumber() }, made: () => {} });

    expect(result).toHaveLength(3);
    await expect(local().validate('random_string', { length: kit.ExactNumber.parse('3') })).rejects.toThrow('random_string requires "length" attribute');
  });

  it.each(['random_string', 'null_resource', 'command_exec'])('plans a %s by the kit it is given', async (type) => {
    expect(await local().plan(type, request)).toEqual({ after: { id: MARK }, replace: [] });
  });

  it('plans a file by the kit it is given', async () => {
    expect(await local().plan('local_file', request)).toEqual({ after: { id: '/from-own' }, replace: [] });
  });

  it.each(['local_file', 'random_string', 'null_resource', 'command_exec'])('types a %s by the kit it is given', async (type) => {
    const { id } = await local().getSchema(type);

    expect(id.type).toEqual({ kind: 'dynamic' });
  });

  it('types a data source by the kit it is given', async () => {
    const { path } = await local().getDataSourceSchema('local_file');

    expect(path.type).toEqual({ kind: 'dynamic' });
  });
});
