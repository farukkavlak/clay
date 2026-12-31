import { types, UNKNOWN } from '@clay/provider';
import { Address, State, STATE_VERSION, ModuleAddress } from '@clay/core';
import { parseReference, ResourceReference } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { Instances } from '../../src/instances/Instances';
import { Planned } from '../../src/values/Planned';
import { Versions } from '../../src/values/Versions';
import { ResourceResolver } from '../../src/expressions/ResourceResolver';
import { neverNull, valueOf } from '../../src/values/Value';
import { blockKey, resourceBlockIn } from '../../src/keys';
import { steps } from '../ast';
import { tableOf } from '../schemas';

const versions = new Versions();

const ref = (spelled: string) => parseReference(steps(...spelled.split('.'))) as ResourceReference;

const held = (id: string, tags: Record<string, unknown>) => ({ resourceType: 'item', name: 'a', attributes: { id, tags } });

const itemNode = blockKey(new Address(ModuleAddress.root, 'item', 'a').block());
const itemIn = resourceBlockIn(new Address(ModuleAddress.root, 'item', 'a'));

describe('ResourceResolver', () => {
  const resolver = new ResourceResolver(new Instances(), new Planned(versions), tableOf([['resource', {}]]), versions);
  const context = new Address(ModuleAddress.root, 'resource', 'main');

  const mockState: State = {
    version: STATE_VERSION,
    serial: 0,
    resources: {
      'resource.test': {
        resourceType: 'resource',
        name: 'test',
        attributes: {
          id: 'res-123',
          simple: 'value',
          settings: { type: 'a', value: 'b' },
        },
      },
    },
  };

  it('resolves simple attribute', () => {
    const { value: result } = resolver.resolve(ref('resource.test.simple'), context, mockState);
    expect(result).toEqual(valueOf(types.string, 'value'));
  });

  // No schema names its type, so it is inferred from the data.
  it('returns a map from state as it is, keys named type and value included, as an object', () => {
    const { value: result } = resolver.resolve(ref('resource.test.settings'), context, mockState);
    expect(result).toEqual(valueOf(types.object({ type: types.string, value: types.string }), { type: 'a', value: 'b' }));
  });

  it('leaves out a mark on a part that is gone, so what is worked out from the rest is known', () => {
    const settings = { resourceType: 'resource', name: 'test', attributes: { settings: { type: 'a' } }, sensitive: [['settings', 'secret']] };
    const { value: result } = resolver.resolve(ref('resource.test.settings'), context, { ...mockState, resources: { 'resource.test': settings } });
    expect(result).toEqual(valueOf(types.object({ type: types.string }), { type: 'a' }));
  });

  it('reads a value as the type its schema names', () => {
    const schemas = tableOf([['resource', { settings: { type: types.map(types.string) } }]]);
    const { value: result } = new ResourceResolver(new Instances(), new Planned(versions), schemas, versions).resolve(ref('resource.test.settings'), context, mockState);

    expect(result).toEqual(valueOf(types.map(types.string), { type: 'a', value: 'b' }));
  });

  it('reads the id as it reads any value the resource holds', () => {
    const { value: result } = resolver.resolve(ref('resource.test.id'), context, mockState);
    expect(result.data).toBe('res-123');
  });

  it('reads a resource in neither the plan nor state as not known yet', () => {
    expect(resolver.resolve(ref('resource.missing.id'), context, mockState).value).toEqual(valueOf(types.dynamic, UNKNOWN));
  });

  it('reads a whole resource, or self, in neither the plan nor state as an object, with the type each attribute will have', () => {
    const named = new ResourceResolver(new Instances(), new Planned(versions), tableOf([['resource', { id: { type: types.string }, size: { type: types.number } }]]), versions);
    const later = { value: valueOf(types.object({ id: types.string, size: types.number }), { id: UNKNOWN, size: UNKNOWN }), path: [] };

    expect(named.resolve(ref('resource.missing'), context, mockState)).toEqual(later);
    expect(named.resolveSelf({ kind: 'self', path: [] }, new Address(ModuleAddress.root, 'resource', 'missing'), mockState)).toEqual(later);
  });

  // State holds every attribute, so an unknown name is refused at plan, where it is written.
  it.each(['missing', 'toString', 'constructor', 'hasOwnProperty'])('refuses %s, which state does not hold', (name) => {
    const position = { file: 'main.clay', line: 3, column: 7 };
    const read = () => resolver.resolve(ref(`resource.test.${name}`), context, mockState, position);

    expect(read).toThrow(expect.objectContaining({ message: `resource has no attribute "${name}"`, position }));
  });

  // A schema attribute missing from state was left out.
  it('reads a name its schema has and state does not hold as null, of the type the schema names', () => {
    const named = new ResourceResolver(new Instances(), new Planned(versions), tableOf([['resource', { note: { type: types.string } }]]), versions);

    expect(named.resolve(ref('resource.test.note'), context, mockState).value).toEqual(valueOf(types.string, null));
  });

  it('reads each attribute with the parts of it the state says are sensitive', () => {
    const state = { ...mockState, resources: { 'resource.test': { ...mockState.resources['resource.test'], sensitive: [['simple'], ['settings', 'value']] } } };
    const read = (spelled: string) => resolver.resolve(ref(spelled), context, state).value.marks?.paths();

    expect(read('resource.test.simple')).toEqual([[]]);
    expect(read('resource.test.settings')).toEqual([['value']]);
    expect(read('resource.test.id')).toBeUndefined();
  });

  // An update gives the resource in state a new attributes object, the resource itself staying.
  it('reads what an update leaves in state, not what it read before', () => {
    const resource = { ...mockState.resources['resource.test'] };
    const state = { ...mockState, resources: { 'resource.test': resource } };
    const reading = new ResourceResolver(new Instances(), new Planned(versions), tableOf([['resource', {}]]), versions);
    reading.resolve(ref('resource.test.simple'), context, state);

    resource.attributes = { ...resource.attributes, simple: 'updated' };

    expect(reading.resolve(ref('resource.test.simple'), context, state).value.data).toBe('updated');
  });

  // A resource the plan creates or changes is read from the plan, not state.
  describe('an instance the plan will create or change', () => {
    const planned = new Planned(versions);
    planned.set(Address.parse('resource.test'), { simple: 'new', later: UNKNOWN, made: UNKNOWN }, [], true);
    const planning = new ResourceResolver(new Instances(), planned, tableOf([['resource', { made: { type: types.list(types.string), computed: true } }]]), versions);

    it('reads what its configuration sets, not what state holds', () => {
      expect(planning.resolve(ref('resource.test.simple'), context, mockState).value.data).toBe('new');
    });

    it('reads each attribute with the parts of it the plan says are sensitive, whatever the state says', () => {
      const marked = new Planned(versions);
      marked.set(Address.parse('resource.test'), { simple: 'new', settings: { type: 'a', value: UNKNOWN } }, [['simple'], ['settings', 'value']], true);
      const state = { ...mockState, resources: { 'resource.test': { ...mockState.resources['resource.test'], sensitive: [['id']] } } };
      const read = (spelled: string) =>
        new ResourceResolver(new Instances(), marked, tableOf([['resource', {}]]), versions).resolve(ref(spelled), context, state).value.marks?.paths();

      expect(read('resource.test.simple')).toEqual([[]]);
      expect(read('resource.test.settings')).toEqual([['value']]);
      expect(read('resource.test.id')).toBeUndefined();
    });

    it('reads what the plan holds once it plans the instance again', () => {
      const again = new Planned(versions);
      const sensitive = [['settings']];
      again.set(Address.parse('resource.test'), { simple: 'first' }, sensitive, true);
      const reading = new ResourceResolver(new Instances(), again, tableOf([['resource', {}]]), versions);
      reading.resolve(ref('resource.test.simple'), context, mockState);

      again.set(Address.parse('resource.test'), { simple: 'second' }, sensitive, true);

      expect(reading.resolve(ref('resource.test.simple'), context, mockState).value.data).toBe('second');
    });

    // It comes back unknown, so the caller can take the remaining steps.
    it.each([
      ['a value its configuration does not know yet', 'resource.test.later', types.dynamic],
      ['a value its provider computes', 'resource.test.made', types.list(types.string)],
    ])('reads %s as not known yet, with the type its schema names', (_, spelled, type) => {
      expect(planning.resolve(ref(spelled), context, mockState).value).toEqual(valueOf(type, UNKNOWN));
    });

    // Nothing sets it, so it reads as null.
    it('reads a name its schema has and nothing sets as null, of the type the schema names', () => {
      const named = new ResourceResolver(new Instances(), planned, tableOf([['resource', { note: { type: types.string } }]]), versions);

      expect(named.resolve(ref('resource.test.note'), context, mockState).value).toEqual(valueOf(types.string, null));
    });
  });

  describe('every instance of a block with count or for_each', () => {
    const schemas = tableOf([['item', { id: { type: types.string, computed: true }, tags: { type: types.map(types.dynamic) } }]]);
    const item = types.object({ id: types.string, tags: types.map(types.dynamic) });
    const state: State = {
      version: STATE_VERSION,
      serial: 0,
      resources: {
        'item.a[0]': held('zero', { n: 'text' }),
        'item.a[1]': held('one', { n: true }),
        'item.a["x"]': held('ex', {}),
      },
    };

    const reading = (instances: Instances, planned = new Planned(versions)) => new ResourceResolver(instances, planned, schemas, versions);
    const read = (instances: Instances, planned = new Planned(versions)) => reading(instances, planned).resolve(ref('item.a'), context, state);

    const counted = (count: number) => {
      const instances = new Instances();
      instances.declare(itemNode, 'count');
      instances.setCount(itemIn, count);
      return instances;
    };

    // Each instance keeps what its own tags hold; the list's type is the schema's.
    it('reads a list in index order under count, one object of the schema for each instance', () => {
      expect(read(counted(2))).toEqual({
        value: valueOf(types.list(item), [
          { id: 'zero', tags: { n: 'text' } },
          { id: 'one', tags: { n: true } },
        ]),
        path: [],
      });
    });

    it('reads a map by key under for_each', () => {
      const instances = new Instances();
      instances.declare(itemNode, 'for_each');
      instances.setEach(itemIn, new Map([['x', valueOf(types.string, 'x')]]));

      expect(read(instances).value).toEqual(valueOf(types.map(item), { x: { id: 'ex', tags: {} } }));
    });

    it('reads every instance with the sensitive parts of each, under its index or its key', () => {
      const marked = {
        ...state,
        resources: { ...state.resources, 'item.a[1]': { ...held('one', { n: true }), sensitive: [['tags', 'n']] }, 'item.a["x"]': { ...held('ex', {}), sensitive: [['id']] } },
      };
      const each = new Instances();
      each.declare(itemNode, 'for_each');
      each.setEach(itemIn, new Map([['x', valueOf(types.string, 'x')]]));
      const all = (instances: Instances) => new ResourceResolver(instances, new Planned(versions), schemas, versions).resolve(ref('item.a'), context, marked).value.marks?.paths();

      expect(all(counted(2))).toEqual([[1, 'tags', 'n']]);
      expect(all(each)).toEqual([['x', 'id']]);
      expect(read(counted(2)).value.marks).toBeUndefined();
    });

    describe('read again', () => {
      it('reads every instance once for all that read it', () => {
        const resolver = reading(counted(2));

        expect(resolver.resolve(ref('item.a'), context, state).value).toBe(resolver.resolve(ref('item.a'), context, state).value);
      });

      it('reads every instance again once the plan plans one of them', () => {
        const planned = new Planned(versions);
        const resolver = reading(counted(2), planned);
        resolver.resolve(ref('item.a'), context, state);

        planned.set(Address.parse('item.a[1]'), { id: 'new', tags: {} }, [], true);

        expect(resolver.resolve(ref('item.a'), context, state).value.data).toEqual([
          { id: 'zero', tags: { n: 'text' } },
          { id: 'new', tags: {} },
        ]);
      });

      it('reads every instance again once its count is read again', () => {
        const instances = counted(2);
        const resolver = reading(instances);
        resolver.resolve(ref('item.a'), context, state);

        instances.setCount(itemIn, 1);

        expect(resolver.resolve(ref('item.a'), context, state).value.data).toEqual([{ id: 'zero', tags: { n: 'text' } }]);
      });

      it('reads every instance again from another state', () => {
        const resolver = reading(counted(1));
        resolver.resolve(ref('item.a'), context, state);

        const other = { ...state, resources: { 'item.a[0]': held('other', {}) } };

        expect(resolver.resolve(ref('item.a'), context, other).value.data).toEqual([{ id: 'other', tags: {} }]);
      });

      it('reads every instance again once state is written where it was read', () => {
        const changing = { ...state, resources: { 'item.a[0]': held('zero', {}) } };
        const writes = new Versions();
        const resolver = new ResourceResolver(counted(1), new Planned(writes), schemas, writes);
        resolver.resolve(ref('item.a'), context, changing);

        changing.resources['item.a[0]'] = held('applied', {});
        writes.changed(itemIn);

        expect(resolver.resolve(ref('item.a'), context, changing).value.data).toEqual([{ id: 'applied', tags: {} }]);
      });
    });

    it('reads an empty list where count is 0', () => {
      expect(read(counted(0)).value).toEqual(valueOf(types.list(item), []));
    });

    it('reads an instance the plan creates from the plan, with what only the apply makes as unknown', () => {
      const planned = new Planned(versions);
      planned.set(Address.parse('item.a[1]'), { id: UNKNOWN, tags: { n: 'new' } }, [], true);

      expect(read(counted(2), planned).value.data).toEqual([
        { id: 'zero', tags: { n: 'text' } },
        { id: UNKNOWN, tags: { n: 'new' } },
      ]);
    });

    // Its type is known, so what reads it is still checked.
    it.each([
      ['its count is not read yet', new Instances()],
      ['one instance is in neither the plan nor state', counted(3)],
    ])('is not known yet where %s, and keeps its type', (_, instances) => {
      instances.declare(itemNode, 'count');

      expect(read(instances).value).toEqual(neverNull(valueOf(types.list(item), UNKNOWN)));
    });
  });
});
