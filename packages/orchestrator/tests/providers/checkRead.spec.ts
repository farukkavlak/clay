import { MAX_NESTING, Schema, Type, types, UNKNOWN } from '@clay/provider';
import { ExpectedError } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { checkConfigSchema, checkDataSourceRead, checkDataSourceSchema, checkProvisionerSchema, checkRead, checkSchema } from '../../src/providers/providerResult';

const schema: Schema = { label: { type: types.string, required: true }, made: { type: types.string, computed: true } };
const bug = 'echo read what the resource cannot hold, which is a bug in the provider:';

describe('what a provider read back', () => {
  it('takes what the schema has', () => {
    expect(() => checkRead('echo', schema, { label: 'b', made: 'm' })).not.toThrow();
  });

  it('refuses a name the schema does not have', () => {
    expect(() => checkRead('echo', schema, { label: 'a', volume: 'high' })).toThrow(`${bug}\n  volume = "high", which the schema does not have`);
  });

  it('refuses a value not known, where it is', () => {
    expect(() => checkRead('echo', schema, { label: 'a', made: { at: [UNKNOWN] } })).toThrow(`${bug}\n  made["at"][0] is not known; a read returns every value`);
  });

  // Every object answers to `constructor`, so the schema has to hold the name itself to have it.
  it('refuses a name the schema does not have, whatever its name', () => {
    expect(() => checkRead('echo', schema, { constructor: 'x' })).toThrow(`${bug}\n  constructor = "x", which the schema does not have`);
  });

  it('names every value it cannot hold', () => {
    expect(() => checkRead('echo', schema, { a: '1', b: UNKNOWN })).toThrow(`${bug}\n  a = "1", which the schema does not have\n  b is not known; a read returns every value`);
  });
});

describe('what a data source read', () => {
  const read = 'echo read what the data source cannot hold, which is a bug in the provider:';

  it('refuses a value not known, where it is', () => {
    expect(() => checkDataSourceRead('echo', schema, { label: '1', made: { c: UNKNOWN } })).toThrow(`${read}\n  made["c"] is not known; a read returns every value`);
  });

  it('refuses a name the schema does not have', () => {
    expect(() => checkDataSourceRead('echo', schema, { label: 'a', volume: 'high' })).toThrow(`${read}\n  volume = "high", which the schema does not have`);
  });
});

describe('a schema a data source gives', () => {
  it.each([
    ['forceNew', { label: { type: types.string, forceNew: true } }],
    ['kept', { label: { type: types.string, computed: true, kept: true } }],
  ] satisfies [string, Schema][])('is refused where a value is %s', (flag, given) => {
    expect(() => checkDataSourceSchema('echo', given)).toThrow(`data source echo marks label ${flag}, but only a resource can be ${flag}, which is a bug in the provider`);
  });

  it('is taken as it is when it marks nothing a resource alone can be', () => {
    expect(checkDataSourceSchema('echo', schema)).toEqual(schema);
  });
});

describe('a schema a provider gives', () => {
  it('is refused where a value is kept and not computed', () => {
    const given: Schema = { lid: { type: types.string, kept: true } };

    expect(() => checkSchema('echo', given)).toThrow('echo keeps lid, which it does not compute; only a computed value can be kept, which is a bug in the provider');
  });

  it.each([
    ['required', { type: types.bool, required: true, default: false }, 'echo gives lid a default, but it is required, which is a bug in the provider'],
    ['computed', { type: types.bool, computed: true, optional: true, default: false }, 'echo gives lid a default, but it computes it, which is a bug in the provider'],
    ['of another type', { type: types.bool, default: 'no' }, 'echo gives lid a default its type does not hold, which is a bug in the provider'],
    ['null', { type: types.bool, default: null }, 'echo gives lid a default of null, which is a bug in the provider'],
    ['not known', { type: types.string, default: UNKNOWN }, 'echo gives lid a default that is not known, which is a bug in the provider'],
    ['a set out of order', { type: types.set(types.string), default: ['b', 'a'] }, 'echo gives lid a default its type holds as ["a","b"], which is a bug in the provider'],
    [
      'an object short of an optional attribute',
      { type: types.object({ a: types.string, b: types.string }, ['b']), default: { a: 'x' } },
      'echo gives lid a default its type holds as {"a":"x","b":null}, which is a bug in the provider',
    ],
  ])('is refused where a default is %s', (_, definition, message) => {
    expect(() => checkSchema('echo', { lid: definition })).toThrow(message);
  });

  it('takes a default its type holds', () => {
    const given: Schema = { lid: { type: types.bool, default: false } };

    expect(checkSchema('echo', given)).toEqual(given);
  });

  it.each([
    ['a name the schema does not have', { out: { type: types.string, computed: true, sensitiveWith: ['in'] } }, 'echo marks out sensitive with in, an attribute it does not have'],
    ['its own name', { out: { type: types.string, computed: true, sensitiveWith: ['out'] } }, 'echo marks out sensitive with itself'],
    [
      'a value it does not compute',
      { in: { type: types.string }, out: { type: types.string, sensitiveWith: ['in'] } },
      'echo marks out sensitive with others, which it does not compute; only a computed value can be',
    ],
    [
      'something other than names',
      { out: { type: types.string, computed: true, sensitiveWith: 'in' } } as unknown as Schema,
      'echo marks out sensitive with something other than a list of names',
    ],
    [
      'a list holding other than names',
      { out: { type: types.string, computed: true, sensitiveWith: [1] } } as unknown as Schema,
      'echo marks out sensitive with something other than a list of names',
    ],
  ] satisfies [string, Schema, string][])('is refused where a value is sensitive with %s', (_, given, message) => {
    expect(() => checkSchema('echo', given)).toThrow(`${message}, which is a bug in the provider`);
    expect(() => checkDataSourceSchema('echo', given)).toThrow(`data source ${message}, which is a bug in the provider`);
  });

  it('takes a computed value sensitive with others it has', () => {
    const given: Schema = { in: { type: types.string }, out: { type: types.string, computed: true, sensitiveWith: ['in'] } };

    expect(checkSchema('echo', given)).toEqual(given);
    expect(checkDataSourceSchema('echo', given)).toEqual(given);
  });

  it('is refused for a data source with a default, which is never planned', () => {
    const given: Schema = { lid: { type: types.bool, default: false } };

    expect(() => checkDataSourceSchema('echo', given)).toThrow('data source echo gives lid a default, but only a resource can have one, which is a bug in the provider');
  });
});

// A provider written in JavaScript has no type check, and a saved plan with such a type would be refused as a broken file.
describe('a type a schema gives', () => {
  const broken = { box: { type: { kind: 'object', attributes: { lid: types.string }, optional: ['lip'] } } } as unknown as Schema;

  it.each([
    ['a resource', () => checkSchema('echo', broken), 'echo'],
    ['a data source', () => checkDataSourceSchema('echo', broken), 'data source echo'],
  ])('is refused for %s when it is not whole', (_, check, named) => {
    expect(check).toThrow(`${named} gives box a type Clay cannot read, which is a bug in the provider`);
  });
});

describe('a schema a provisioner gives', () => {
  it.each([
    ['forceNew', { command: { type: types.string, forceNew: false } }],
    ['computed', { command: { type: types.string, computed: true } }],
    ['optional', { command: { type: types.string, optional: true } }],
    ['kept', { command: { type: types.string, kept: true } }],
    ['sensitiveWith', { command: { type: types.string, sensitiveWith: [] } }],
    ['default', { command: { type: types.string, default: 'x' } }],
  ] satisfies [string, Schema][])('is refused where a value is given %s', (flag, given) => {
    expect(() => checkProvisionerSchema('echo', given)).toThrow(`provisioner echo gives command ${flag}, but only a resource takes it, which is a bug in the provisioner`);
  });

  const deep = Array.from({ length: MAX_NESTING + 1 }).reduce<Type>((inner) => types.list(inner), types.string);

  // The provisioner gave it, so the message blames the provisioner.
  it.each([
    ['no schema', 'x', 'provisioner echo gives no schema'],
    ['no definition', { command: 'x' }, 'provisioner echo gives command no definition'],
    ['a type Clay cannot read', { command: { type: { kind: 'text' } } }, 'provisioner echo gives command a type Clay cannot read'],
    ['a type nested too deep', { command: { type: deep } }, `provisioner echo gives command a type that is nested more than ${MAX_NESTING} levels deep`],
    ['a flag that is no boolean', { command: { type: types.string, required: 'yes' } }, 'provisioner echo gives command a required that is no boolean'],
  ])('is refused where it is %s, as a bug in the provisioner', (_, given, message) => {
    expect(() => checkProvisionerSchema('echo', given)).toThrow(`${message}, which is a bug in the provisioner`);
  });

  it('is taken as it is when it marks only what the configuration gives', () => {
    const given: Schema = { command: { type: types.string, required: true, sensitive: true } };

    expect(checkProvisionerSchema('echo', given)).toEqual(given);
  });
});

describe('a schema that puts attributes in a group of which exactly one is set', () => {
  const text = { type: types.string, oneOf: 'body' };

  it.each([
    ['a resource', checkSchema],
    ['a data source', checkDataSourceSchema],
    ['a provisioner', checkProvisionerSchema],
  ])('is taken for %s', (_, check) => {
    const given: Schema = { text, bytes: text };

    expect(check('echo', given)).toEqual(given);
  });

  it.each([
    ['alone', { text }, 'puts text alone in the group "body", which needs another'],
    ['required', { text: { ...text, required: true }, bytes: text }, 'puts text in the group "body" and requires it too'],
    ['computed', { text: { ...text, computed: true, optional: true }, bytes: text }, 'puts text in the group "body" and computes it too'],
    ['given a default', { text: { ...text, default: 'x' }, bytes: text }, 'puts text in the group "body" and gives it a default too'],
    ['named by no text', { text: { ...text, oneOf: 1 }, bytes: text } as unknown as Schema, 'gives text a oneOf that is no name'],
  ] satisfies [string, Schema, string][])('is refused where a value in it is %s', (_, given, problem) => {
    expect(() => checkSchema('echo', given)).toThrow(`echo ${problem}, which is a bug in the provider`);
  });

  it.each([
    ['a data source', () => checkDataSourceSchema('echo', { text }), 'data source echo puts text alone in the group "body", which needs another, which is a bug in the provider'],
    [
      'a provisioner',
      () => checkProvisionerSchema('echo', { text }),
      'provisioner echo puts text alone in the group "body", which needs another, which is a bug in the provisioner',
    ],
  ])('is checked for %s as well', (_, check, message) => {
    expect(check).toThrow(message);
  });
});

describe('a schema that cannot be copied', () => {
  /** Holds the parts given, and one whose reading throws. */
  const throwing = (name: string, parts: Record<string, unknown> = {}) =>
    Object.defineProperty({ ...parts }, name, {
      enumerable: true,
      get: () => {
        throw new TypeError('x is undefined');
      },
    });

  const list: Record<string, unknown> = { kind: 'list' };
  list.element = list;
  const map: Record<string, unknown> = {};
  map.self = map;
  const doubled = Array.from({ length: 40 }).reduce<Type>((inner) => types.object({ a: inner, b: inner }), types.string);
  const half = { type: types.string, default: 'x'.repeat(32 * 1024 * 1024) };
  const { proxy: gone, revoke } = Proxy.revocable({}, {});
  revoke();

  const CHECKS: [string, (type: string, given: unknown) => Schema, string, string][] = [
    ['a resource', checkSchema, 'echo', 'provider'],
    ['a data source', checkDataSourceSchema, 'data source echo', 'provider'],
    ['a provider block', checkConfigSchema, 'provider "echo"', 'provider'],
    ['a provisioner', checkProvisionerSchema, 'provisioner echo', 'provisioner'],
  ];

  describe.each(CHECKS)('of %s', (_, check, named, owner) => {
    it.each([
      ['a type that holds itself', { lid: { type: list } }, 'lid a type that is nested more than 100 levels deep'],
      ['a default that holds itself', { lid: { type: types.dynamic, default: map } }, 'lid a default that is nested more than 100 levels deep'],
      ['a type too large to walk', { lid: { type: doubled } }, 'lid a type that is larger than 64 MB'],
      ['definitions that are too large together', { box: half, lid: half }, 'lid a default that is larger than 64 MB'],
      ['a type whose reading throws', { lid: throwing('type') }, 'lid a type that cannot be read'],
      ['a kind of a type whose reading throws', { lid: { type: throwing('kind') } }, 'lid a type that cannot be read'],
      ['a flag whose reading throws', { lid: throwing('computed', { type: types.string }) }, 'lid a computed that cannot be read'],
      ['a definition whose reading throws', throwing('lid'), 'lid a definition that cannot be read'],
      ['a definition that is gone', { lid: gone }, 'lid a definition that cannot be read'],
      ['a schema that is gone', gone, 'a schema that cannot be read'],
    ])('is refused for %s', (__, given, problem) => {
      expect(() => check('echo', given)).toThrow(new ExpectedError(`${named} gives ${problem}, which is a bug in the ${owner}`));
    });

    it('is taken where an object type is as deep as a type may be', () => {
      const type = Array.from({ length: MAX_NESTING }).reduce<Type>((inner) => types.object({ in: inner }), types.string);

      expect(check('echo', { lid: { type } })).toEqual({ lid: { type } });
      expect(() => check('echo', { lid: { type: types.object({ in: type }) } })).toThrow(`${named} gives lid a type that is nested more than 100 levels deep`);
    });
  });

  it('is refused with what its reading threw as the cause', () => {
    expect(() => checkSchema('echo', throwing('lid'))).toThrow(expect.objectContaining({ cause: expect.objectContaining({ thrown: new TypeError('x is undefined') }) }));
  });

  it('is held as it was, whatever the provider changes in its own after', () => {
    const attributes: Record<string, Type> = { in: types.string };
    const given: Schema = { lid: { type: { kind: 'object', attributes } } };

    const held = checkSchema('echo', given);
    attributes.in = types.bool;

    expect(held).toEqual({ lid: { type: types.object({ in: types.string }) } });
  });
});
