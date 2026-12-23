import { Address, BlockAddress, DataAddress, DataBlockAddress, Module, ModuleAddress } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { blockKey, callIn, callKey, dataBlockIn, contextIn, dataBlockKey, localKey, ModuleCall, moduleOf, outputKey, unkeyed, variableKey, WrittenCall } from '../src/keys';

describe('keys', () => {
  it.each([
    ['at the root', ModuleAddress.root.child('app'), 'module:app'],
    ['in a module', ModuleAddress.root.child('app').child('db'), 'module.app.module:db'],
  ])('keys the call of a module %s by the call as the configuration writes it', (_, module, key) => {
    expect(callKey(module.module())).toBe(key);
  });

  it('keys a call in one instance of the module that calls it, the same for every instance it makes there', () => {
    expect(callIn(ModuleAddress.root.child('app', 0).child('db', 1))).toBe('module.app[0].module:db');
  });

  it.each([
    ['a variable', (module: Module) => variableKey(module, 'x'), 'vars:x'],
    ['a local', (module: Module) => localKey(module, 'x'), 'locals:x'],
    ['an output', (module: Module) => outputKey(module, 'x'), 'outputs:x'],
  ])('keys %s by its kind and name, after its module', (_, keyIn, key) => {
    expect(keyIn(ModuleAddress.root.module())).toBe(key);
    expect(keyIn(ModuleAddress.root.child('app').child('db').module())).toBe(`module.app.module.db.${key}`);
  });

  it('keys a data source by its kind and name, after its module as the configuration writes it', () => {
    const keyIn = (module: ModuleAddress) => dataBlockKey(new DataAddress(module, 'local_file', 'x', 2).block());

    expect(keyIn(ModuleAddress.root)).toBe('data:local_file.x');
    expect(keyIn(ModuleAddress.root.child('app', 0).child('db'))).toBe('module.app.module.db.data:local_file.x');
  });

  it('keys a data source in one instance of its module, the same for every instance it makes there', () => {
    expect(dataBlockIn(new DataAddress(ModuleAddress.root.child('app', 0), 'local_file', 'x', 2))).toBe('module.app[0].data:local_file.x');
  });

  it('keys a resource by its block as the configuration writes it, with no key of an instance or of a module', () => {
    expect(blockKey(new Address(ModuleAddress.root.child('app', 0).child('db', 'x'), 'local_file', 'a', 2).block())).toBe('module.app.module.db.local_file.a');
  });
});

describe('a place as the configuration writes it', () => {
  const app = Module.root.child('app');
  const db = app.child('db');
  const inApp = ModuleAddress.root.child('app');

  it.each([
    ['a resource block', new BlockAddress(app, 'local_file', 'a'), new Address(inApp, 'local_file', 'a')],
    ['a data source block', new DataBlockAddress(app, 'local_file', 'a'), new DataAddress(inApp, 'local_file', 'a')],
    ['a module', app, inApp],
    ['a module call', new WrittenCall(db), new ModuleCall(inApp.child('db'))],
  ])('stands in for every instance of %s, with no key', (_, written, instance) => {
    expect(unkeyed(written)).toStrictEqual(instance);
  });

  it.each([
    ['a resource block, its own', new BlockAddress(app, 'local_file', 'a'), app],
    ['a data source block, its own', new DataBlockAddress(app, 'local_file', 'a'), app],
    ['a module, itself', db, db],
    ['a module call, the caller', new WrittenCall(db), app],
  ])('gives the module read from in %s', (_, written, module) => {
    expect(moduleOf(written)).toEqual(module);
  });

  it('is read in the instance of its module, and an input in the call that makes the instance', () => {
    const instance = inApp.child('db', 1);

    expect(contextIn(db, instance)).toEqual(instance);
    expect(contextIn(new WrittenCall(db), instance)).toEqual(new ModuleCall(instance));
  });
});
