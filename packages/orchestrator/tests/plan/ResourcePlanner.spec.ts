import { ExactNumber, planFromSchema, PlannedChange, PlanRequest, Provider, Schema, types, UNKNOWN } from '@clay/provider';
import { Resource } from '@clay/core';
import { describe, expect, it, vi } from 'vitest';

import { ResourcePlanner } from '../../src/plan/ResourcePlanner';
import { ConfiguredProvider } from '../../src/providers/ConfigHiding';
import { Limit } from '../../src/providers/Limit';
import { ProviderInstances } from '../../src/providers/ProviderInstances';
import { ProviderRegistry } from '../../src/providers/ProviderRegistry';
import { DEFAULT_PARALLELISM } from '../../src/run/parallelism';
import { allSensitive, inferred, Value, valueOf, withSensitive } from '../../src/values/Value';
import { tableOf } from '../schemas';

/** As the configuration writes them: a list is a tuple and a map an object. */
const written = (config: Record<string, unknown>): Record<string, Value> => Object.fromEntries(Object.entries(config).map(([name, data]) => [name, valueOf(inferred(data), data)]));

const schema: Schema = { path: { type: types.string, forceNew: true }, tags: { type: types.map(types.dynamic) }, made: { type: types.string, computed: true } };

function fakeProvider(plan: (request: PlanRequest) => PlannedChange = (request) => planFromSchema(schema, request)) {
  return {
    name: 'fake',
    resources: ['thing'],
    dataSources: [],
    getSchema: async () => schema,
    validate: vi.fn(async () => {}),
    plan: vi.fn(async (_type: string, request: PlanRequest) => plan(request)),
    read: async () => null,
    getDataSourceSchema: async () => ({}),
    validateDataSource: async () => {},
    readDataSource: async () => ({}),
    create: async () => ({ id: 'x', attributes: {} }),
    update: async () => ({}),
    delete: async () => {},
  } satisfies Provider;
}

async function plannerFor(provider: Provider): Promise<ResourcePlanner> {
  const providers = new ProviderRegistry();
  providers.register(() => provider);
  const configured = new ProviderInstances(providers, tableOf([], 'provider'), new Limit(DEFAULT_PARALLELISM));
  await configured.configure(provider.name);

  return new ResourcePlanner(configured, new Limit(DEFAULT_PARALLELISM));
}

type PlanArgs = Parameters<ResourcePlanner['plan']> extends [ConfiguredProvider, ...infer Rest] ? Rest : never;

async function planWith(provider: Provider, ...request: PlanArgs): ReturnType<ResourcePlanner['plan']> {
  const planner = await plannerFor(provider);
  return planner.plan(provider, ...request);
}

const current: Resource = { resourceType: 'thing', name: 'a', attributes: { path: 'a', tags: { x: '1' }, made: 'm' } };

describe('ResourcePlanner', () => {
  it('plans a change in place as its provider plans it', async () => {
    const config = { path: 'a', tags: { x: '2' } };

    expect(await planWith(fakeProvider(), 'thing', schema, current, written(config))).toEqual({
      after: { ...config, made: UNKNOWN },
      replace: false,
      config,
      sensitive: [],
    });
  });

  it('plans a resource it replaces again, as one to create', async () => {
    const provider = fakeProvider();
    const config = { path: 'b', tags: { x: '1' } };

    const planned = await planWith(provider, 'thing', schema, current, written(config));

    expect(planned).toEqual({ after: { ...config, made: UNKNOWN }, replace: true, forcedBy: ['path'], config, sensitive: [] });
    expect(provider.plan).toHaveBeenLastCalledWith('thing', { prior: null, proposed: config, config });
  });

  // The provider plans with converted values, and the apply sends them again.
  it('sends the provider a value converted to the type the schema names, and gives it back', async () => {
    const provider = fakeProvider();
    const converted = { path: '5', tags: {} };

    const planned = await planWith(provider, 'thing', schema, undefined, written({ path: ExactNumber.parse('5'), tags: {} }));

    expect(provider.validate).toHaveBeenCalledWith('thing', converted);
    expect(provider.plan).toHaveBeenCalledWith('thing', { prior: null, proposed: converted, config: converted });
    expect(planned).toEqual({ after: { ...converted, made: UNKNOWN }, replace: false, config: converted, sensitive: [] });
  });

  it('gives the steps to each sensitive part of what it was given, on a create, a change in place and a replace', async () => {
    const tags = withSensitive(valueOf(types.object({ x: types.string, y: types.string }), { x: '2', y: 's' }), [['y']]);
    const marked = (path: string) => ({ path: allSensitive(valueOf(types.string, path)), tags });
    const sensitive = [['path'], ['tags', 'y']];

    expect(await planWith(fakeProvider(), 'thing', schema, undefined, marked('a'))).toMatchObject({ replace: false, sensitive });
    expect(await planWith(fakeProvider(), 'thing', schema, current, marked('a'))).toMatchObject({ replace: false, sensitive });
    expect(await planWith(fakeProvider(), 'thing', schema, current, marked('b'))).toMatchObject({ replace: true, sensitive });
  });

  it('sends the provider a sensitive value as it is, with no mark', async () => {
    const provider = fakeProvider();
    await planWith(provider, 'thing', schema, undefined, { path: allSensitive(valueOf(types.string, 'a')) });

    expect(provider.plan).toHaveBeenCalledWith('thing', { prior: null, proposed: { path: 'a' }, config: { path: 'a' } });
  });

  it('names each attribute that forces a replace once, by the values that change and never by a step inside one', async () => {
    const paths = [['path'], ['tags', 'x'], ['tags', 'y'], ['tags', 'same'], ['made']];
    const provider = fakeProvider((request) => ({ ...planFromSchema(schema, request), after: { ...request.proposed }, replace: paths }));
    const held = { ...current, attributes: { path: 'a', tags: { x: '1', y: '1', same: '1' }, made: 'm' } };

    const planned = await planWith(provider, 'thing', schema, held, written({ path: 'b', tags: { x: '2', y: '2', same: '1' } }));

    expect(planned).toMatchObject({ replace: true, forcedBy: ['path', 'tags'] });
  });

  it('names nothing for a path that starts at no attribute', async () => {
    const provider = fakeProvider((request) => ({ ...planFromSchema(schema, request), after: { ...request.proposed }, replace: [[]] }));

    const planned = await planWith(provider, 'thing', schema, current, written({ path: 'b', tags: { x: '1' } }));

    expect(planned.replace).toBe(true);
    expect(planned).not.toHaveProperty('forcedBy');
  });

  it('names nothing for a tainted resource, whose provider is not asked', async () => {
    const planned = await planWith(fakeProvider(), 'thing', schema, { ...current, tainted: true }, written({ path: 'b', tags: { x: '1' } }));

    expect(planned.replace).toBe(true);
    expect(planned).not.toHaveProperty('forcedBy');
  });

  it('replaces only where a value the provider names changes', async () => {
    const provider = fakeProvider((request) => ({ ...planFromSchema(schema, request), replace: [['path']] }));

    expect(await planWith(provider, 'thing', schema, current, written({ path: 'a', tags: { x: '2' } }))).toMatchObject({ replace: false });
  });

  it.each([
    ['changes', { x: '2' }, true],
    ['stays the same beside a change', { x: '1', y: '2' }, false],
  ])('replaces where a value inside an attribute %s', async (_, tags, replace) => {
    const provider = fakeProvider((request) => ({ ...planFromSchema(schema, request), replace: [['tags', 'x']] }));

    expect(await planWith(provider, 'thing', schema, current, written({ path: 'a', tags }))).toMatchObject({ replace });
  });

  it.each([
    ['changes', (after: Record<string, unknown>) => ({ ...after, path: 'cleaned' }), 'thing planned path = "cleaned", but the configuration sets "a"'],
    ['leaves out', ({ path: _, ...after }: Record<string, unknown>) => after, 'thing planned path = (none), but the configuration sets "a"'],
  ])('refuses a plan that %s a value the configuration sets', async (_, change, message) => {
    const provider = fakeProvider((request) => ({ after: change(planFromSchema(schema, request).after), replace: [] }));

    await expect(planWith(provider, 'thing', schema, undefined, written({ path: 'a' }))).rejects.toThrow(message);
  });

  it('refuses a plan with a value the configuration does not set and the provider does not compute', async () => {
    const provider = fakeProvider((request) => ({ after: { ...request.proposed, extra: 'x' }, replace: [] }));

    await expect(planWith(provider, 'thing', schema, undefined, written({ path: 'a' }))).rejects.toThrow(
      'thing planned extra, which the configuration does not set and thing does not compute'
    );
  });

  describe('a value kept until the resource is replaced', () => {
    const keeping: Schema = { ...schema, serial: { type: types.string, computed: true, kept: true } };
    const held: Resource = { ...current, attributes: { ...current.attributes, serial: 's' } };
    const remaking = (request: PlanRequest) => ({ after: { ...planFromSchema(keeping, request).after, serial: UNKNOWN }, replace: [] });

    it('refuses a provider that plans it as not known on a change in place', async () => {
      await expect(planWith(fakeProvider(remaking), 'thing', keeping, held, written({ path: 'a', tags: { x: '2' } }))).rejects.toThrow(
        'thing planned serial as known after apply on a change in place, though it keeps it until it is replaced, which is a bug in the provider'
      );
    });

    it('takes it as not known on a replacement, which makes it again', async () => {
      const provider = fakeProvider((request) => ({ ...remaking(request), replace: [['path']] }));

      expect(await planWith(provider, 'thing', keeping, held, written({ path: 'b', tags: { x: '1' } }))).toMatchObject({
        after: { serial: UNKNOWN },
        replace: true,
      });
    });
  });

  it('checks the values with the provider before it asks for a plan', async () => {
    const provider = fakeProvider();
    provider.validate.mockRejectedValue(new Error('path is wrong'));

    await expect(planWith(provider, 'thing', schema, undefined, written({ path: 'a' }))).rejects.toThrow('path is wrong');
    expect(provider.plan).not.toHaveBeenCalled();
  });

  it('asks the provider to check a value not known yet, as it is', async () => {
    const provider = fakeProvider();

    await planWith(provider, 'thing', schema, undefined, written({ path: 'a', tags: { x: UNKNOWN } }));

    expect(provider.validate).toHaveBeenCalledWith('thing', { path: 'a', tags: { x: UNKNOWN } });
    expect(provider.plan).toHaveBeenCalled();
  });
});
