import { Address, ModuleAddress } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { blockKey, callKey } from '../src/keys';

describe('keys', () => {
  it.each([
    ['at the root', ModuleAddress.root.child('app'), 'module:app'],
    ['in a module', ModuleAddress.root.child('app').child('db'), 'module.app.module:db'],
  ])('keys the call of a module %s in the module that calls it', (_, module, key) => {
    expect(callKey(module)).toBe(key);
  });

  it('keys a resource by its block as the configuration writes it, with no key of an instance or of a module', () => {
    expect(blockKey(new Address(ModuleAddress.root.child('app', 0).child('db', 'x'), 'local_file', 'a', 2))).toBe('module.app.module.db.local_file.a');
  });
});
