import { describe, expect, it } from 'vitest';

import { Address, isModulePath, ModuleAddress } from '../src/index';

describe('ModuleAddress', () => {
  it.each([
    ['the root, as nothing', ModuleAddress.root, ''],
    ['a module', ModuleAddress.root.child('app'), 'module.app'],
    ['each module with its key', ModuleAddress.root.child('app', 0).child('db', 'x.y'), 'module.app[0].module.db["x.y"]'],
  ])('writes %s', (_, module, written) => {
    expect(module.toString()).toBe(written);
  });

  it('writes a resource in a module instance after it', () => {
    expect(new Address(ModuleAddress.root.child('app', 'a'), 'local_file', 'b', 1).toString()).toBe('module.app["a"].local_file.b[1]');
  });

  it('drops the key of every module for the module as the configuration writes it', () => {
    expect(ModuleAddress.root.child('app', 0).child('db').child('web', 'a').withoutKeys().toString()).toBe('module.app.module.db.module.web');
  });

  it('drops the key of every module for the module its instances are made from', () => {
    expect(ModuleAddress.root.child('app', 0).child('db').child('web', 'a').module().toString()).toBe('module.app.module.db.module.web');
  });

  it('gives the module instance that calls a module, and the name of its call', () => {
    const db = ModuleAddress.root.child('app', 0).child('db', 'x');

    expect([db.caller.toString(), db.name]).toEqual(['module.app[0]', 'db']);
    expect(ModuleAddress.root.child('app').caller).toEqual(ModuleAddress.root);
  });

  it.each([
    ['caller', () => ModuleAddress.root.caller],
    ['name', () => ModuleAddress.root.name],
    ['whole call', () => ModuleAddress.root.withoutKey()],
  ])('says it is a bug where the %s of the root module is asked for', (_, ask) => {
    expect(ask).toThrow(new Error('the root module has no call, which is a bug'));
  });

  const instance = ModuleAddress.root.child('a', 1).child('b', 0);

  it.each([
    ['the root', ModuleAddress.root, 0],
    ['a module in a module', instance, 2],
  ])('says how many calls deep %s is', (_, module, depth) => {
    expect(module.depth).toBe(depth);
  });

  it.each([
    ['an instance its count made', instance, 0],
    ['an instance its for_each made', ModuleAddress.root.child('a', 'x'), 'x'],
    ['a call with no count or for_each', ModuleAddress.root.child('a', 1).child('b'), undefined],
    ['the root', ModuleAddress.root, undefined],
  ])('gives the key of %s', (_, module, key) => {
    expect(module.key).toBe(key);
  });

  it.each([
    [0, ''],
    [1, 'module.a[1]'],
    [2, 'module.a[1].module.b[0]'],
    [3, 'module.a[1].module.b[0]'],
  ])('gives the module %s calls deep that an instance sits in', (depth, written) => {
    expect(instance.upTo(depth).toString()).toBe(written);
  });

  it.each([
    [0, 'module.a[1].module.b[0]'],
    [1, 'module.b[0]'],
    [2, ''],
    [3, ''],
  ])('gives the calls past the first %s', (depth, written) => {
    expect(instance.below(depth).toString()).toBe(written);
  });

  it('drops the key of its own call only, for every instance of that call', () => {
    expect(instance.withoutKey().toString()).toBe('module.a[1].module.b');
  });

  it('leaves the module it grows from as it was', () => {
    const app = ModuleAddress.root.child('app');
    app.child('db');

    expect(app.toString()).toBe('module.app');
  });
});

describe('isModulePath', () => {
  it.each([
    ['no modules', []],
    ['modules with and without a key', [{ name: 'app', key: 0 }, { name: 'db' }, { name: 'web', key: 'a' }]],
  ])('takes %s', (_, value) => {
    expect(isModulePath(value)).toBe(true);
  });

  it.each([
    ['a name alone, not a step', ['app']],
    ['a step with no name', [{ key: 0 }]],
    ['a key that is no key', [{ name: 'app', key: -1 }]],
    ['a step that is null', [null]],
    ['no list', { name: 'app' }],
  ])('refuses %s', (_, value) => {
    expect(isModulePath(value)).toBe(false);
  });
});
