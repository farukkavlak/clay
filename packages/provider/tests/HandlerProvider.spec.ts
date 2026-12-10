import { describe, expect, it } from 'vitest';

import { DataSourceHandler, HandlerProvider, ResourceHandler, types } from '../src/index';

const handler = (extra: Partial<ResourceHandler> = {}): ResourceHandler => ({
  getSchema: async () => ({ name: { type: types.string } }),
  validate: async () => {},
  plan: async ({ proposed }) => ({ after: proposed, replace: [] }),
  read: async (prior) => prior,
  create: async ({ planned }) => planned,
  update: async ({ planned }) => planned,
  delete: async () => {},
  ...extra,
});

const reading: DataSourceHandler = {
  getSchema: async () => ({ text: { type: types.string, computed: true } }),
  validate: async () => {},
  read: async (inputs) => ({ text: `read ${String(inputs.name)}` }),
};

class Handled extends HandlerProvider {
  readonly name = 'handled';

  constructor() {
    super(
      new Map([
        ['plain', handler()],
        ['found', handler({ importResource: async (id) => ({ name: id }), identify: async ({ name }) => ({ key: `thing ${String(name)}`, name: 'the thing' }) })],
      ]),
      new Map([['source', reading]])
    );
  }
}

describe('a provider made of handlers', () => {
  it('lists its types, and as importable only those whose handler imports', () => {
    const provider = new Handled();

    expect([provider.resources, provider.dataSources, provider.importable]).toEqual([['plain', 'found'], ['source'], ['found']]);
  });

  it('hands each call to the handler of its type', async () => {
    const provider = new Handled();

    expect(await provider.importResource('found', 'a', {})).toEqual({ name: 'a' });
    expect(await provider.identify('found', { name: 'a' })).toEqual({ key: 'thing a', name: 'the thing' });
    expect(await provider.readDataSource('source', { name: 'b' })).toEqual({ text: 'read b' });
  });

  it('identifies nothing where the handler cannot', async () => {
    expect(await new Handled().identify('plain', { name: 'a' })).toBeUndefined();
  });

  it.each([
    ['a resource type it does not have', (provider: Handled) => provider.getSchema('other'), 'Unsupported resource type: other'],
    ['a data source type it does not have', (provider: Handled) => provider.readDataSource('other', {}), 'Unsupported data source type: other'],
    ['an import of a type whose handler does not import', (provider: Handled) => provider.importResource('plain', 'a', {}), 'plain cannot be imported'],
  ])('refuses %s', async (_, call, message) => {
    await expect(call(new Handled())).rejects.toThrow(message);
  });
});
