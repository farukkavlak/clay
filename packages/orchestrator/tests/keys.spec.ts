import { Address, ModuleAddress } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { blockKey, callKey, dataSourceKey, localKey, outputKey, variableKey } from '../src/keys';

describe('keys', () => {
  it.each([
    ['at the root', ModuleAddress.root.child('app'), 'module:app'],
    ['in a module', ModuleAddress.root.child('app').child('db'), 'module.app.module:db'],
  ])('keys the call of a module %s in the module that calls it', (_, module, key) => {
    expect(callKey(module)).toBe(key);
  });

  it.each([
    ['a variable', (module: ModuleAddress) => variableKey(module, 'x'), 'vars:x'],
    ['a local', (module: ModuleAddress) => localKey(module, 'x'), 'locals:x'],
    ['an output', (module: ModuleAddress) => outputKey(module, 'x'), 'outputs:x'],
    ['a data source', (module: ModuleAddress) => dataSourceKey(module, 'local_file', 'x'), 'data:local_file.x'],
  ])('keys %s by its kind and name, after its module where it is in one', (_, keyIn, key) => {
    expect(keyIn(ModuleAddress.root)).toBe(key);
    expect(keyIn(ModuleAddress.root.child('app', 0).child('db'))).toBe(`module.app[0].module.db.${key}`);
  });

  it('keys a resource by its block as the configuration writes it, with no key of an instance or of a module', () => {
    expect(blockKey(new Address(ModuleAddress.root.child('app', 0).child('db', 'x'), 'local_file', 'a', 2))).toBe('module.app.module.db.local_file.a');
  });
});
