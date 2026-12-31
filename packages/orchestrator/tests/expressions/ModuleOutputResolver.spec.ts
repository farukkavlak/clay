import { ExactNumber, Type, types, UNKNOWN } from '@clay/provider';
import { Address, ModuleAddress } from '@clay/core';
import { ModuleOutputReference, parseReference, Step } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { ModuleInstances } from '../../src/instances/ModuleInstances';
import { ModuleOutputResolver } from '../../src/expressions/ModuleOutputResolver';
import { ScopeManager } from '../../src/config/ScopeManager';
import { Versions } from '../../src/values/Versions';
import { neverNull, Value, valueOf } from '../../src/values/Value';
import { steps } from '../ast';
import { runCall } from '../calls';

const record = (url: string, port: unknown) => ({ url, port });

const ref = (...parts: (string | number | Step)[]) => parseReference(steps(...parts)) as ModuleOutputReference;

const root = ModuleAddress.root;

/** `module.web` with `count = 2` and one output, called from `caller`, which is the root or `module.app[1]`. */
const counted = (caller = root) => {
  const writes = new Versions();
  const scopes = new ScopeManager(writes);
  const calls = new ModuleInstances();
  const parent = ModuleAddress.unkeyed(caller.module());
  if (!caller.isRoot()) runCall(calls, root, 'app', { count: 2 });
  calls.declare(parent.child('web').module(), 'count');
  runCall(calls, parent, 'web', { count: 2 });
  scopes.declareOutputs(parent.child('web').module(), new Map([['url', types.string]]), new Map());
  const write = (key: number, url: string) => scopes.setOutput(caller.child('web', key), 'url', valueOf(types.string, url));
  write(0, 'zero');
  write(1, 'one');
  const resolver = new ModuleOutputResolver(scopes, calls, writes);
  const read = () => resolver.resolve(ref('module', 'web'), new Address(caller, 'resource', 'main')).value;

  return { calls, write, read };
};

/** A resolver of its own, with `module.web` called with count and `module.db` with for_each. */
const fresh = () => {
  const versions = new Versions();
  const scopes = new ScopeManager(versions);
  const modules = new ModuleInstances();
  modules.declare(root.child('web').module(), 'count');
  modules.declare(root.child('db').module(), 'for_each');

  return { scopes, resolver: new ModuleOutputResolver(scopes, modules, versions) };
};

describe('ModuleOutputResolver', () => {
  const context = new Address(ModuleAddress.root, 'resource', 'main');

  it('reads an output of a module', () => {
    const { scopes, resolver } = fresh();
    scopes.setOutput(root.child('app'), 'ip_address', valueOf(types.string, '10.0.0.1'));

    expect(resolver.resolve(ref('module', 'app', 'ip_address'), context)).toEqual({ value: valueOf(types.string, '10.0.0.1'), path: [] });
  });

  it('reads an output of a module called from another module', () => {
    const { scopes, resolver } = fresh();
    scopes.setOutput(root.child('parent').child('child'), 'value', valueOf(types.number, ExactNumber.parse('42')));

    const nestedContext = new Address(ModuleAddress.root.child('parent'), 'resource', 'main');
    expect(resolver.resolve(ref('module', 'child', 'value'), nestedContext).value.data).toEqual(ExactNumber.parse('42'));
  });

  it('reads the output of the instance an index names, and gives back the steps into it', () => {
    const { scopes, resolver } = fresh();
    const tags = valueOf(types.object({ env: types.string }), { env: 'b' });
    scopes.setOutput(root.child('web', 1), 'tags', tags);

    expect(resolver.resolve(ref('module', 'web', 1, 'tags', 'env'), context)).toEqual({ value: tags, path: steps('env') });
  });

  it('reads the output of the instance a key names', () => {
    const { scopes, resolver } = fresh();
    scopes.setOutput(root.child('db', 'eu'), 'url', valueOf(types.string, 'eu-url'));

    expect(resolver.resolve(ref('module', 'db', { key: 'eu' }, 'url'), context).value.data).toBe('eu-url');
  });

  it.each([
    ['no key on a module called with for_each', ref('module', 'db', 'url'), 'module.db has for_each, so name one of it by key, as in module.db["key"]'],
    ['a key after a dot on a module called with for_each', ref('module', 'db', 'eu', 'url'), 'module.db has for_each, so name one of it by key, as in module.db["key"]'],
    ['an index on a module called with for_each', ref('module', 'db', 0, 'url'), 'module.db has for_each, so name one of it by key, as in module.db["key"]'],
    ['an index on a module called without count', ref('module', 'app', 0, 'ip_address'), 'module.app has no count, so it takes no index'],
    ['no index on a module called with count', ref('module', 'web', 'tags'), 'module.web has count, so name one of it by index, as in module.web[0]'],
    ['an index where the output goes', ref('module', 'web', 0, 1), 'Reference "module.web[0][1]" has an index where it needs a name'],
    ['an output that is no name', ref('module', 'app', { key: 'a b' }), 'Reference "module.app["a b"]" has "a b" where it needs a name'],
  ])('refuses %s', (_, reference, message) => {
    expect(() => fresh().resolver.resolve(reference, context)).toThrow(message);
  });

  it('reads an output not worked out yet as not known, beside one that is', () => {
    const { scopes, resolver } = fresh();
    scopes.setOutput(root.child('app'), 'url', valueOf(types.string, 'app-url'));

    expect(resolver.resolve(ref('module', 'app', 'val'), context).value).toEqual(valueOf(types.dynamic, UNKNOWN));
  });

  it('reads a whole module as an object while one of its outputs is not worked out yet, with the type that output names', () => {
    const { scopes, resolver } = fresh();
    scopes.declareOutputs(
      root.child('app').module(),
      new Map<string, Type>([
        ['url', types.string],
        ['val', types.number],
      ]),
      new Map()
    );
    scopes.setOutput(root.child('app'), 'url', valueOf(types.string, 'app-url'));

    expect(resolver.resolve(ref('module', 'app'), context).value).toEqual(valueOf(types.object({ url: types.string, val: types.number }), { url: 'app-url', val: UNKNOWN }));
  });

  // Its type is known, so what reads it is still checked.
  it('reads every instance as not known while its count is not, and keeps its type', () => {
    const { scopes, resolver } = fresh();
    scopes.declareOutputs(root.child('web').module(), new Map([['url', types.string]]), new Map());

    expect(resolver.resolve(ref('module', 'web'), context).value).toEqual(neverNull(valueOf(types.list(types.object({ url: types.string })), UNKNOWN)));
  });

  describe('a whole module', () => {
    const writes = new Versions();
    const scopes = new ScopeManager(writes);
    const calls = new ModuleInstances();
    const whole = new ModuleOutputResolver(scopes, calls, writes);
    const site = (instance: ModuleAddress, url: string, port: Value) => {
      scopes.setOutput(instance, 'url', valueOf(types.string, url));
      scopes.setOutput(instance, 'port', port);
    };
    const number = (text: string) => valueOf(types.number, ExactNumber.parse(text));

    const outputs = new Map([
      ['url', types.dynamic],
      ['port', types.dynamic],
    ]);
    scopes.declareOutputs(root.child('app').module(), outputs, new Map());
    scopes.declareOutputs(root.child('web').module(), outputs, new Map());
    scopes.declareOutputs(root.child('db').module(), outputs, new Map());
    calls.declare(root.child('web').module(), 'count');
    calls.declare(root.child('db').module(), 'for_each');
    runCall(calls, root, 'web', { count: 2 });
    runCall(calls, root, 'db', { forEach: ['eu', 'us'] });
    site(root.child('app'), 'app-url', number('80'));
    site(root.child('web', 0), 'web-0', number('80'));
    site(root.child('web', 1), 'web-1', valueOf(types.string, '8080'));
    site(root.child('db', 'eu'), 'eu-url', number('5432'));
    site(root.child('db', 'us'), 'us-url', valueOf(types.tuple([types.string]), ['5432']));

    it('reads one instance as an object of every output it declares', () => {
      expect(whole.resolve(ref('module', 'app'), context).value.data).toEqual(record('app-url', ExactNumber.parse('80')));
      expect(whole.resolve(ref('module', 'web', 0), context).value).toEqual(
        valueOf(types.object({ url: types.string, port: types.number }), record('web-0', ExactNumber.parse('80')))
      );
    });

    // A string can hold a number, so the two instances take one type, as tolist gives them.
    it('reads every instance under count as a list, each output in one type', () => {
      expect(whole.resolve(ref('module', 'web'), context)).toEqual({
        value: valueOf(types.list(types.object({ url: types.string, port: types.string })), [record('web-0', '80'), record('web-1', '8080')]),
        path: [],
      });
    });

    it('refuses every instance under for_each where an output takes no one type, naming the output', () => {
      expect(() => whole.resolve(ref('module', 'db'), context)).toThrow('module.db cannot join a number and a tuple into one type, at .port in each item');
    });
  });

  describe('read again', () => {
    it('reads every instance once for all that read it', () => {
      const { read } = counted();

      expect(read()).toBe(read());
    });

    it('reads every instance again once one of its outputs is written again', () => {
      const { write, read } = counted();
      read();

      write(1, 'again');

      expect(read()).toEqual(valueOf(types.list(types.object({ url: types.string })), [{ url: 'zero' }, { url: 'again' }]));
    });

    it('reads every instance again in a module instance once one of its outputs is written again', () => {
      const { write, read } = counted(root.child('app', 1));
      read();

      write(1, 'again');

      expect(read().data).toEqual([{ url: 'zero' }, { url: 'again' }]);
    });

    it('reads every instance again once its count is read again', () => {
      const { calls, read } = counted();
      read();

      runCall(calls, root, 'web', { count: 1 });

      expect(read().data).toEqual([{ url: 'zero' }]);
    });
  });
});
