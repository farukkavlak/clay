import { CreateRequest, ExactNumber, PlanRequest, Provider, Schema, types, UNKNOWN, UpdateRequest } from '@clay/provider';
import { Address, emptyState, State, ModuleAddress } from '@clay/core';
import { AttributeValue, ResourceBlock, spell } from '@clay/parser';
import { PlanAction } from '@clay/planner';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ActionExecutor, Running } from '../../src/run/ActionExecutor';
import { ProvisionerRunner } from '../../src/run/ProvisionerRunner';
import { ResourcePlanner } from '../../src/plan/ResourcePlanner';
import { ModuleInstances } from '../../src/instances/ModuleInstances';
import { Planned } from '../../src/values/Planned';
import { Versions } from '../../src/values/Versions';
import { resourceBlockIn } from '../../src/keys';
import { ProviderInstances } from '../../src/providers/ProviderInstances';
import { ProviderRegistry } from '../../src/providers/ProviderRegistry';
import { ProvisionerRegistry } from '../../src/providers/ProvisionerRegistry';
import { Provisioning } from '../../src/providers/Provisioning';
import { Instances } from '../../src/instances/Instances';
import { BlockReader } from '../../src/walk/BlockReader';
import { InstanceKeys } from '../../src/expressions/references/InstanceKeys';
import { ReferenceResolver } from '../../src/expressions/ReferenceResolver';
import { UnresolvedReferenceError } from '../../src/expressions/UnresolvedReferenceError';
import { SameObjects } from '../../src/checks/sameObject';
import { ScopeManager } from '../../src/config/ScopeManager';
import { InMemoryFiles } from '../../src/config/ConfigFiles';
import { Limit } from '../../src/providers/Limit';
import { DEFAULT_PARALLELISM } from '../../src/run/parallelism';
import { map, ref, resourceBlock, str } from '../ast';
import { schemasOf, tableOf } from '../schemas';

/** An action with what its block gives, which the run hands over beside it. */
type Step = PlanAction & { attributes?: Record<string, AttributeValue> };

/** The block the action is made from, where it gives any attributes. */
const runningOf = ({ resourceType, name, attributes }: Step): Running => (attributes ? { resource: resourceBlock(resourceType, name, attributes) } : {});

const run = (executor: ActionExecutor, { attributes, ...action }: Step, state: State) => executor.execute(action, state, runningOf({ ...action, attributes }));

/** A map known in part: `a` unknown, `b` known. */
const withTags = (tags: Record<string, string>): Step => ({
  type: 'CREATE',
  resourceType: 'test',
  name: 'main',
  attributes: { tags: map(Object.fromEntries(Object.entries(tags).map(([key, value]) => [key, str(value)]))) },
  planned: { tags: { a: UNKNOWN, b: 'x' } },
  after: { tags: { a: UNKNOWN, b: 'x' } },
});

/** A list known in part: the first item known, the second unknown. */
const withList = (items: string[]): Step => ({
  type: 'CREATE',
  resourceType: 'test',
  name: 'main',
  attributes: { l: { type: 'List', value: items.map((item) => str(item)), position: str('').position } },
  planned: { l: ['a', UNKNOWN] },
  after: { l: ['a', UNKNOWN] },
});

const schema: Schema = {
  path: { type: types.string },
  old: { type: types.string },
  tags: { type: types.map(types.dynamic) },
  l: { type: types.list(types.dynamic), optional: true, computed: true },
  result: { type: types.string, computed: true },
  a: { type: types.string, computed: true },
  b: { type: types.string, computed: true },
  n: { type: types.number, computed: true },
};

const create = (after: Record<string, unknown>): Step => ({
  type: 'CREATE',
  resourceType: 'test',
  name: 'main',
  attributes: { path: str('p') },
  planned: { path: 'p' },
  after,
});

/** An action on `test.main[1]` whose block sets `path`. */
const at = (type: Step['type']): Step => ({ type, resourceType: 'test', name: 'main', key: 1, attributes: { path: str('p') }, planned: { path: 'p' }, after: { path: 'p' } });

/** Counts the work inside it, so a provider call can tell whether it took its turn. */
class Watched extends Limit {
  inside = 0;

  override async run<T>(work: () => Promise<T>): Promise<T> {
    return super.run(async () => {
      this.inside += 1;
      try {
        return await work();
      } finally {
        this.inside -= 1;
      }
    });
  }
}

const bug = 'test returned what the plan did not show, which is a bug in the provider:';

describe('ActionExecutor', () => {
  let providers: ProviderRegistry;
  let executor: ActionExecutor;
  let mockProvider: Provider;
  let mockState: State;
  let versions: Versions;
  let limit: Watched;
  let provisioners: ProvisionerRunner;

  beforeEach(async () => {
    mockState = emptyState();
    mockProvider = {
      name: 'mock',
      resources: ['test'],
      dataSources: [],
      validate: vi.fn(),
      create: vi.fn(async (_type: string, { config }: CreateRequest) => config),
      update: vi.fn(async (_type: string, { config }: UpdateRequest) => config),
      delete: vi.fn(),
      read: vi.fn(),
      getDataSourceSchema: vi.fn().mockResolvedValue({}),
      validateDataSource: vi.fn(),
      readDataSource: vi.fn(),
      getSchema: vi.fn(async () => schema),
      // Plans the configuration as set, unless a test overrides it.
      plan: vi.fn(async (_type: string, request: PlanRequest) => ({ after: request.config, replace: [] })),
    };

    providers = new ProviderRegistry();
    providers.register(() => mockProvider);
    const instances = new Instances();
    const modules = new ModuleInstances();
    versions = new Versions();
    const scopes = new ScopeManager(versions);
    const resolver = new ReferenceResolver(
      scopes,
      new Map(),
      schemasOf(),
      instances,
      modules,
      new Planned(versions),
      new InstanceKeys(instances, modules),
      versions,
      new InMemoryFiles({}),
      'default'
    );
    const reads = new BlockReader(scopes, resolver, instances, modules);
    limit = new Watched(DEFAULT_PARALLELISM);
    const configured = new ProviderInstances(providers, tableOf([], 'provider'), limit);
    await configured.configure(mockProvider.name);
    provisioners = new ProvisionerRunner(new Provisioning(new ProvisionerRegistry(), limit), reads);
    executor = new ActionExecutor(configured, provisioners, reads, new ResourcePlanner(configured, limit), new SameObjects(configured, limit), versions, limit);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const context = new Address(ModuleAddress.root, 'test', 'main');

  function plansAtApply(after: Record<string, unknown>, replace: (string | number)[][] = []): void {
    vi.mocked(mockProvider.plan).mockImplementationOnce(async (_type, request) => ({ after: { ...after, ...request.config }, replace }));
  }

  function hold(): void {
    mockState.resources['test.main[1]'] = { resourceType: 'test', name: 'main', key: 1, attributes: { path: 'old' } };
  }

  function created(attributes: Record<string, unknown>): void {
    vi.mocked(mockProvider.create).mockResolvedValueOnce(attributes);
  }

  /** Gives `object` to `made`, then fails. */
  function failsAfter(object: Record<string, unknown>): void {
    vi.mocked(mockProvider.create).mockImplementationOnce(async (_type, { made }) => {
      made(object);
      throw new Error('read failed');
    });
  }

  // Every step runs after what it reads, so only a bug or a changed state brings such a value here.
  describe('a value still not known at apply', () => {
    const block: ResourceBlock = {
      ...resourceBlock('test', 'main', { path: ref('test', 'gone', 'path') }),
      provisioners: [
        { provisionerType: { value: 'shell', position: str('').position }, attributes: { command: ref('test', 'gone', 'path') }, names: {}, position: str('').position },
      ],
    };
    const refused = { message: 'test.gone is not made', block: 'resource "test" "main"' };

    beforeEach(() => {
      const resolving = vi.spyOn(ReferenceResolver.prototype, 'resolveValue').mockImplementation(() => {
        throw new UnresolvedReferenceError('test.gone is not made');
      });
      onTestFinished(() => resolving.mockRestore());
    });

    it('is refused in a resource, and its provider is asked for nothing', async () => {
      await expect(executor.execute(create({ path: UNKNOWN }), mockState, { resource: block })).rejects.toMatchObject(refused);
      expect(mockProvider.create).not.toHaveBeenCalled();
    });

    it('is refused in a provisioner', async () => {
      mockState.resources['test.main'] = { resourceType: 'test', name: 'main', attributes: {} };

      await expect(provisioners.provision({ address: context, declaration: spell(block) }, block, mockState)).rejects.toMatchObject(refused);
    });
  });

  describe('execute', () => {
    it('throws if provider not found', async () => {
      const action: Step = {
        type: 'CREATE',
        resourceType: 'unknown',
        name: 'main',
        attributes: {},
      };

      await expect(run(executor, action, mockState)).rejects.toThrow('No provider handles');
    });

    it('throws on unknown action type', async () => {
      const action = {
        type: 'UNKNOWN',
        resourceType: 'test',
        name: 'main',
        attributes: {},
      };

      // The planner never produces this type, so the cast forces it.
      await expect(run(executor, action as unknown as Step, mockState)).rejects.toThrow('Unknown action type');
    });

    it('only refreshes the dependencies on a NO_OP action', async () => {
      const key = context.toString();
      mockState.resources[key] = { resourceType: 'test', name: 'main', attributes: {}, dependencies: ['test.old'] };
      const action: Step = { type: 'NO_OP', resourceType: 'test', name: 'main', dependencies: ['test.new'] };

      await run(executor, action, mockState);

      expect(mockProvider.create).not.toHaveBeenCalled();
      expect(mockProvider.update).not.toHaveBeenCalled();
      expect(mockProvider.delete).not.toHaveBeenCalled();
      expect(mockState.resources[key].dependencies).toEqual(['test.new']);
    });

    it('executes a DELETE action and takes the resource out of state', async () => {
      const key = context.toString();
      mockState.resources[key] = { resourceType: 'test', name: 'main', attributes: { id: 'existing-id' } };
      const action: Step = {
        type: 'DELETE',
        resourceType: 'test',
        name: 'main',
      };

      await run(executor, action, mockState);

      expect(mockProvider.delete).toHaveBeenCalledWith('test', { id: 'existing-id' });
      expect(mockState.resources[key]).toBeUndefined();
    });
  });

  describe('counting each write to state', () => {
    // What reads every instance of the block reads them again after it.
    it.each(['CREATE', 'UPDATE', 'NO_OP', 'DELETE'] as const)('counts a %s as a write to its block', async (type) => {
      if (type !== 'CREATE') hold();

      await run(executor, at(type), mockState);

      expect(versions.of(resourceBlockIn(context))).toBe(1);
    });

    it('counts a create whose result is off the plan, since state holds what it made', async () => {
      created({ path: 'other' });

      await expect(run(executor, at('CREATE'), mockState)).rejects.toThrow(bug);
      expect(versions.of(resourceBlockIn(context))).toBe(1);
    });

    it('counts an update whose result is off the plan, since state holds what it returned', async () => {
      hold();
      vi.mocked(mockProvider.update).mockResolvedValueOnce({ path: 'other' });

      await expect(run(executor, at('UPDATE'), mockState)).rejects.toThrow(bug);
      expect(versions.of(resourceBlockIn(context))).toBe(1);
    });
  });

  describe('creating', () => {
    it('throws if a CREATE is not given what its block gives', async () => {
      const action: Step = {
        type: 'CREATE',
        resourceType: 'test',
        name: 'main',
      };

      await expect(run(executor, action, mockState)).rejects.toThrow('missing the block it is made from');
    });

    it('writes the new resource whole: its values and dependencies, and nothing copied from the ast', async () => {
      const action: Step = {
        type: 'CREATE',
        resourceType: 'test',
        name: 'main',
        attributes: { path: str('p') },
        planned: { path: 'p' },
        after: { path: 'p' },
        dependencies: ['test.dep'],
      };

      await run(executor, action, mockState);

      expect(mockState.resources[context.toString()]).toEqual({
        resourceType: 'test',
        name: 'main',
        modulePath: [],
        attributes: { path: 'p' },
        dependencies: ['test.dep'],
      });
    });
  });

  describe('updating', () => {
    it('throws if an UPDATE is not given what its block gives', async () => {
      const action: Step = {
        type: 'UPDATE',
        resourceType: 'test',
        name: 'main',
      };

      await expect(run(executor, action, mockState)).rejects.toThrow('missing the block it is made from');
    });

    it('refuses an update of a resource state does not hold', async () => {
      const action: Step = {
        type: 'UPDATE',
        resourceType: 'test',
        name: 'missing',
        attributes: {},
        planned: {},
        after: {},
      };

      await expect(run(executor, action, mockState)).rejects.toThrow(/^the state holds no object at test\.missing, which is a bug$/);
    });

    it('sends only the config attributes and drops the ones the config no longer sets', async () => {
      const key = context.toString();
      mockState.resources[key] = {
        resourceType: 'test',
        name: 'main',
        attributes: { old: 'val', dropped: 'val' },
      };

      const action: Step = {
        type: 'UPDATE',
        resourceType: 'test',
        name: 'main',
        attributes: { old: str('updated') },
        planned: { old: 'updated' },
        after: { old: 'updated' },
      };

      await run(executor, action, mockState);

      expect(mockProvider.update).toHaveBeenCalledWith('test', { prior: { old: 'val', dropped: 'val' }, config: { old: 'updated' }, planned: { old: 'updated' } });
      expect(mockState.resources[key].attributes).toEqual({ old: 'updated' });
    });

    it('writes the dependencies the action carries', async () => {
      const key = context.toString();
      mockState.resources[key] = { resourceType: 'test', name: 'main', attributes: {}, dependencies: ['test.old'] };
      const action: Step = { type: 'UPDATE', resourceType: 'test', name: 'main', attributes: {}, planned: {}, after: {}, dependencies: ['test.dep'] };

      await run(executor, action, mockState);

      expect(mockState.resources[key].dependencies).toEqual(['test.dep']);
    });
  });

  describe('holding to the plan', () => {
    it.each(['CREATE', 'UPDATE', 'REPLACE'] as const)('refuses a %s without the values it was planned with', async (type) => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: {} };

      await expect(run(executor, { type, resourceType: 'test', name: 'main', attributes: {} }, mockState)).rejects.toThrow(`${type} action missing the values it was planned with`);
    });

    // A replace deletes first, so finding an off-plan value after the delete would leave nothing.
    it('leaves a resource to be replaced as it was when a value is off the plan', async () => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      const action: Step = {
        type: 'REPLACE',
        resourceType: 'test',
        name: 'main',
        attributes: { path: str('other') },
        planned: { path: 'new' },
        after: { path: 'new' },
      };

      await expect(run(executor, action, mockState)).rejects.toThrow('the plan showed path = "new", but it now comes to "other". Plan again.');
      expect(mockProvider.delete).not.toHaveBeenCalled();
      expect(mockProvider.create).not.toHaveBeenCalled();
    });

    it('runs a map known in part whose known part comes to what the plan showed', async () => {
      await run(executor, withTags({ a: 'y', b: 'x' }), mockState);

      expect(mockProvider.create).toHaveBeenCalledWith('test', { config: { tags: { a: 'y', b: 'x' } }, planned: { tags: { a: 'y', b: 'x' } }, made: expect.any(Function) });
    });

    it.each([
      ['a known part comes to another', { a: 'y', b: 'z' }, 'the plan showed tags = {"a":"(known after apply)","b":"x"}, but it now comes to {"a":"y","b":"z"}. Plan again.'],
      ['it has a key the plan did not', { a: 'y', b: 'x', c: 'w' }, 'but it now comes to {"a":"y","b":"x","c":"w"}'],
    ])('refuses a map known in part when %s', async (_, tags, refused) => {
      await expect(run(executor, withTags(tags), mockState)).rejects.toThrow(refused);
    });

    it('runs a list known in part whose known items come to what the plan showed', async () => {
      await run(executor, withList(['a', 'z']), mockState);

      expect(mockProvider.create).toHaveBeenCalledWith('test', { config: { l: ['a', 'z'] }, planned: { l: ['a', 'z'] }, made: expect.any(Function) });
    });

    it.each([
      ['a known item comes to another', ['b', 'z']],
      ['it holds more items than the plan did', ['a', 'z', 'q']],
    ])('refuses a list known in part when %s', async (_, items) => {
      await expect(run(executor, withList(items), mockState)).rejects.toThrow(
        `the plan showed l = ["a","(known after apply)"], but it now comes to ${JSON.stringify(items)}. Plan again.`
      );
    });

    it('refuses a value the plan did not have', async () => {
      const action: Step = { type: 'CREATE', resourceType: 'test', name: 'main', attributes: { path: str('p') }, planned: {}, after: {} };

      await expect(run(executor, action, mockState)).rejects.toThrow('the plan showed path = (none), but it now comes to "p". Plan again.');
    });
  });

  // The plan at apply may know a value the first plan did not, so the provider gets that one.
  it('gives the provider what it planned at apply', async () => {
    plansAtApply({ result: 'r' });
    created({ path: 'p', result: 'r' });

    await run(executor, create({ path: 'p', result: UNKNOWN }), mockState);

    expect(mockProvider.create).toHaveBeenCalledWith('test', { config: { path: 'p' }, planned: { path: 'p', result: 'r' }, made: expect.any(Function) });
  });

  describe('a create that fails after it made the object', () => {
    it('keeps the object it gave in state, tainted, with what it never came to know as null', async () => {
      failsAfter({ path: 'p', result: UNKNOWN, l: ['a', UNKNOWN] });

      await expect(run(executor, create({ path: 'p', result: UNKNOWN }), mockState)).rejects.toThrow('read failed');
      expect(mockState.resources[context.toString()]).toMatchObject({ attributes: { path: 'p', result: null, l: ['a', null] }, tainted: true });
      expect(versions.of(resourceBlockIn(context))).toBe(1);
    });

    it('keeps nothing where it gave no object', async () => {
      vi.mocked(mockProvider.create).mockRejectedValueOnce(new Error('refused'));

      await expect(run(executor, create({ path: 'p' }), mockState)).rejects.toThrow('refused');
      expect(mockState.resources).toEqual({});
    });

    it('is not what a bug in Clay after the create is, though the object may be lost', async () => {
      const bugInClay = new TypeError('x is undefined');
      vi.mocked(mockProvider.create).mockImplementationOnce(async (_type, { made }) => {
        made({});
        return {};
      });
      const turn = Limit.prototype.run;
      const spy = vi.spyOn(Limit.prototype, 'run').mockImplementation(async function (this: Limit, work) {
        const result = await turn.call(this, work);
        if (vi.mocked(mockProvider.create).mock.calls.length > 0) throw bugInClay;
        return result;
      });

      onTestFinished(() => spy.mockRestore());

      await expect(run(executor, create({ path: 'p' }), mockState)).rejects.toBe(bugInClay);
    });

    it('deposes the old object on a replace that creates first, as a create that succeeds does', async () => {
      const old = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      mockState.resources[context.toString()] = old;
      failsAfter({ path: 'p' });

      await expect(run(executor, { ...create({ path: 'p' }), type: 'REPLACE', createBeforeDestroy: true }, mockState)).rejects.toThrow('read failed');
      expect(mockState.resources[context.toString()]).toMatchObject({ attributes: { path: 'p' }, tainted: true });
      expect(mockState.deposed).toEqual({ [context.toString()]: [{ attributes: { path: 'old' } }] });
    });
  });

  describe('holding what the apply returned to the plan', () => {
    it('stops a create that returns another value, and keeps what it made in state', async () => {
      created({ path: 'q' });

      await expect(run(executor, create({ path: 'p' }), mockState)).rejects.toThrow(`${bug}\n  path = "q", where the plan showed "p"`);
      expect(mockState.resources[context.toString()]).toMatchObject({ attributes: { path: 'q' } });
    });

    it('stops an update that returns a value the plan did not have, and keeps what it returned in state', async () => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      vi.mocked(mockProvider.update).mockResolvedValueOnce({ path: 'p', extra: 'x' });
      const action: Step = {
        type: 'UPDATE',
        resourceType: 'test',
        name: 'main',
        attributes: { path: str('p') },
        planned: { path: 'p' },
        after: { path: 'p' },
      };

      await expect(run(executor, action, mockState)).rejects.toThrow(`${bug}\n  extra = "x", which the plan did not have`);
      expect(mockState.resources[context.toString()].attributes).toEqual({ path: 'p', extra: 'x' });
    });

    it('stops a replace whose create returns another value, and keeps the new resource in state', async () => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      created({ path: 'q' });

      await expect(run(executor, { ...create({ path: 'p' }), type: 'REPLACE' }, mockState)).rejects.toThrow(bug);
      expect(mockState.resources[context.toString()]).toMatchObject({ attributes: { path: 'q' } });
    });

    it('holds a value the configuration sets to what it came to, where the plan did not know it', async () => {
      created({ path: 'q' });

      await expect(run(executor, create({ path: UNKNOWN }), mockState)).rejects.toThrow(`${bug}\n  path = "q", where the plan showed "p"`);
    });

    it('takes any value where the plan did not know one the provider makes', async () => {
      plansAtApply({ result: UNKNOWN });
      created({ path: 'p', result: 'r' });

      await run(executor, create({ path: 'p', result: UNKNOWN }), mockState);

      expect(mockState.resources[context.toString()].attributes).toEqual({ path: 'p', result: 'r' });
    });

    it.each([
      ['a value missing', { path: 'p' }, { result: 'r' }, 'result is missing, where the plan showed "r"'],
      ['a value not known', { path: 'p', result: UNKNOWN }, { result: 'r' }, 'result is not known; an apply returns every value'],
      ['an item of a list', { path: 'p', l: ['a', 'x'] }, { l: ['a', 'b'] }, 'l[1] = "x", where the plan showed "b"'],
    ])('names %s', async (_, returned, planned, line) => {
      plansAtApply(planned);
      created(returned);

      await expect(run(executor, create({ path: 'p', ...planned }), mockState)).rejects.toThrow(`${bug}\n  ${line}`);
    });

    // The resource exists, so state keeps it, and the run stops on the provider bug.
    it('refuses a value its schema does not hold, and keeps what it made in state', async () => {
      plansAtApply({ n: ExactNumber.parse('5') });
      created({ path: 'p', n: 5 });

      await expect(run(executor, create({ path: 'p', n: ExactNumber.parse('5') }), mockState)).rejects.toThrow(
        'test returned what its schema does not hold, which is a bug in the provider: n is a JavaScript number, where its type is a number'
      );
      expect(mockState.resources[context.toString()].attributes).toEqual({ path: 'p', n: 5 });
    });

    it('names every value that differs', async () => {
      plansAtApply({ a: '1', b: '2' });
      created({ path: 'p', a: 'x', b: 'y' });

      await expect(run(executor, create({ path: 'p', a: '1', b: '2' }), mockState)).rejects.toThrow(
        `${bug}\n  a = "x", where the plan showed "1"\n  b = "y", where the plan showed "2"`
      );
    });

    it.each(['CREATE', 'UPDATE', 'REPLACE'] as const)('refuses a %s without what its provider planned', async (type) => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: {} };

      await expect(run(executor, { type, resourceType: 'test', name: 'main', attributes: {}, planned: {} }, mockState)).rejects.toThrow(
        `${type} action missing what its provider planned`
      );
      expect(mockProvider.create).not.toHaveBeenCalled();
      expect(mockProvider.update).not.toHaveBeenCalled();
    });
  });

  describe('planning again at apply', () => {
    it('holds a create to what its provider plans once the values are known', async () => {
      plansAtApply({ result: 'r' });
      created({ path: 'p', result: 'x' });

      await expect(run(executor, create({ path: 'p', result: UNKNOWN }), mockState)).rejects.toThrow(`${bug}\n  result = "x", where the plan showed "r"`);
    });

    it.each([
      ['another value', 's', 'result = "s", where the plan showed "r"'],
      ['no value known', UNKNOWN, 'result is not known, where the plan showed "r"'],
    ])('stops a replace before the delete when its provider plans %s where the plan knew one', async (_, result, line) => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      plansAtApply({ result });

      await expect(run(executor, { ...create({ path: 'p', result: 'r' }), type: 'REPLACE' }, mockState)).rejects.toThrow(
        `test planned at apply what the plan did not show, which is a bug in the provider:\n  ${line}`
      );
      expect(mockProvider.delete).not.toHaveBeenCalled();
      expect(mockProvider.create).not.toHaveBeenCalled();
    });

    it('plans a replace again as a create, since the old resource goes', async () => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };

      await run(executor, { ...create({ path: 'p' }), type: 'REPLACE' }, mockState);

      expect(mockProvider.plan).toHaveBeenCalledWith('test', { prior: null, proposed: { path: 'p' }, config: { path: 'p' } });
    });

    it('stops an update its provider plans at apply to replace', async () => {
      mockState.resources[context.toString()] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      plansAtApply({}, [['path']]);
      const action: Step = { type: 'UPDATE', resourceType: 'test', name: 'main', attributes: { path: str('p') }, planned: { path: 'p' }, after: { path: 'p' } };

      await expect(run(executor, action, mockState)).rejects.toThrow('test planned at apply to replace what the plan changed in place, which is a bug in the provider');
      expect(mockProvider.update).not.toHaveBeenCalled();
    });
  });

  describe('REPLACE', () => {
    it('deletes the old resource, creates the new one and keeps it in state', async () => {
      const key = context.toString();
      mockState.resources[key] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      const action: Step = {
        type: 'REPLACE',
        resourceType: 'test',
        name: 'main',
        attributes: { path: str('new') },
        planned: { path: 'new' },
        after: { path: 'new' },
      };

      await run(executor, action, mockState);

      expect(mockProvider.delete).toHaveBeenCalledWith('test', { path: 'old' });
      expect(mockProvider.create).toHaveBeenCalledWith('test', { config: { path: 'new' }, planned: { path: 'new' }, made: expect.any(Function) });
      expect(mockState.resources[key]).toMatchObject({ attributes: { path: 'new' } });
    });

    // A value unknown at plan is only checked now, so the check must come before the delete.
    it('leaves the old resource as it was when the provider refuses the new values', async () => {
      const key = context.toString();
      mockState.resources[key] = { resourceType: 'test', name: 'main', attributes: { path: 'old' } };
      vi.mocked(mockProvider.validate).mockRejectedValueOnce(new Error('bad path'));
      const action: Step = {
        type: 'REPLACE',
        resourceType: 'test',
        name: 'main',
        attributes: { path: str('new') },
        planned: { path: UNKNOWN },
        after: { path: UNKNOWN },
      };

      await expect(run(executor, action, mockState)).rejects.toThrow('bad path');
      expect(mockProvider.delete).not.toHaveBeenCalled();
      expect(mockState.resources[key]).toMatchObject({ attributes: { path: 'old' } });
    });
  });

  describe('deleting', () => {
    it('refuses a delete of a resource state does not hold, and asks the provider nothing', async () => {
      const action: Step = {
        type: 'DELETE',
        resourceType: 'test',
        name: 'main',
      };

      await expect(run(executor, action, mockState)).rejects.toThrow(/^the state holds no object at test\.main, which is a bug$/);
      expect(mockProvider.delete).not.toHaveBeenCalled();
    });
  });

  describe('an object the plan acts on that state does not hold', () => {
    const replace: Step = { type: 'REPLACE', resourceType: 'test', name: 'main', attributes: { path: str('p') }, planned: { path: 'p' }, after: { path: 'p' } };

    it.each<[string, Step, string]>([
      ['a no-op', { type: 'NO_OP', resourceType: 'test', name: 'main' }, 'object'],
      ['a replace that makes the new object first', { ...replace, createBeforeDestroy: true }, 'object'],
      ['a replace that keeps a value as it was', { ...replace, ignored: [['path']] }, 'object'],
      ['a delete of a deposed object', { type: 'DELETE', resourceType: 'test', name: 'main', deposed: true }, 'deposed object'],
    ])('is refused as a bug in %s, and nothing is sent to the provider', async (_, action, missing) => {
      await expect(run(executor, action, mockState)).rejects.toThrow(new RegExp(`^the state holds no ${missing} at test\\.main, which is a bug$`));
      expect(mockProvider.create).not.toHaveBeenCalled();
      expect(mockProvider.delete).not.toHaveBeenCalled();
    });

    it('is refused as a bug when its provisioners run, and when those that run before its destroy are kept', async () => {
      const block = resourceBlock('test', 'main');
      const message = /^the state holds no object at test\.main, which is a bug$/;

      await expect(provisioners.provision({ address: context, declaration: spell(block) }, block, mockState)).rejects.toThrow(message);
      await expect(provisioners.keepForDestroy(context, block, mockState)).rejects.toThrow(message);
    });
  });

  describe('each provider call', () => {
    let calls: string[];

    beforeEach(async () => {
      calls = [];
      const seen = (call: string) => calls.push(`${call} ${limit.inside > 0 ? 'in turn' : 'outside'}`);
      vi.mocked(mockProvider.getSchema).mockImplementation(async () => {
        seen('getSchema');
        return schema;
      });
      vi.mocked(mockProvider.create).mockImplementation(async (_type, { config }) => {
        seen('create');
        return config;
      });
      vi.mocked(mockProvider.update).mockImplementation(async (_type, { config }) => {
        seen('update');
        return config;
      });
      vi.mocked(mockProvider.delete).mockImplementation(async () => {
        seen('delete');
      });
    });

    it.each([
      ['CREATE', ['getSchema in turn', 'create in turn']],
      ['UPDATE', ['getSchema in turn', 'update in turn']],
      ['REPLACE', ['getSchema in turn', 'delete in turn', 'create in turn']],
      ['DELETE', ['delete in turn']],
    ] as const)('of a %s takes its turn in the run', async (type, expected) => {
      hold();

      await run(executor, at(type), mockState);

      expect(calls).toEqual(expected);
    });

    it('of a deposed object takes its turn in the run', async () => {
      mockState.deposed = { 'test.main[1]': [{ attributes: { path: 'old' } }] };

      await run(executor, { ...at('DELETE'), deposed: true }, mockState);

      expect(calls).toEqual(['delete in turn']);
    });
  });
});
