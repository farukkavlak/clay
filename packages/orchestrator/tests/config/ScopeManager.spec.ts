import { describe, expect, it } from 'vitest';

import { Address, ModuleAddress } from '@clay/core';

import { ScopeManager } from '../../src/config/ScopeManager';
import { blockKey, callKey } from '../../src/keys';
import { Versions } from '../../src/values/Versions';

const scopes = () => new ScopeManager(new Versions());

describe('ScopeManager', () => {
  it.each([
    ['a variable', () => scopes().declaredVariable(ModuleAddress.root.module(), 'v'), 'variable "v" is not declared in the root module, which is a bug'],
    ['a local', () => scopes().declaredLocal(ModuleAddress.root.module(), 'l'), 'local "l" is not declared in the root module, which is a bug'],
    ['a local in a module', () => scopes().declaredLocal(ModuleAddress.root.child('a').module(), 'l'), 'local "l" is not declared in module.a, which is a bug'],
    ['a block', () => scopes().declaredBlock(blockKey(new Address(ModuleAddress.root, 'random_string', 's').block())), 'random_string.s is not declared, which is a bug'],
    ['a module call', () => scopes().declaredCall(callKey(ModuleAddress.root.child('a').module())), 'module:a is not declared, which is a bug'],
    ['the outputs of a module', () => scopes().outputsOf(ModuleAddress.root.child('a').module()), 'the outputs of module.a are not declared, which is a bug'],
    ['the output blocks of a module', () => scopes().outputBlocksOf(ModuleAddress.root.child('a').module()), 'the outputs of module.a are not declared, which is a bug'],
    ['the directory of a module', () => scopes().getDirectory(ModuleAddress.root.child('a').module()), 'the directory of module.a is not loaded, which is a bug'],
  ])('says it is a bug where %s is asked for before it is declared', (_, ask, message) => {
    expect(ask).toThrow(new Error(message));
  });
});
