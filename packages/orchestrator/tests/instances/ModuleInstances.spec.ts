import { types } from '@clay/provider';
import { ModuleAddress } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { ModuleInstances, ReadIn } from '../../src/instances/ModuleInstances';
import { valueOf } from '../../src/values/Value';
import { str } from '../ast';
import { runCall } from '../calls';

const read: ReadIn = (_, parse) => parse(valueOf(types.object({ b: types.string, a: types.string }), { b: 'two', a: 'one' }));

describe('ModuleInstances', () => {
  it('has one instance of the root', () => {
    expect(new ModuleInstances().of(ModuleAddress.root.module())).toEqual([ModuleAddress.root]);
  });

  it('says it is a bug where the instances of a module are asked for before its call is run', () => {
    expect(() => new ModuleInstances().of(ModuleAddress.root.child('a').module())).toThrow(
      new Error('the instances of module.a are asked for before its call is run, which is a bug')
    );
  });

  it('makes the instance of a module in a module under the instance of the module that calls it', () => {
    const modules = new ModuleInstances();

    runCall(modules, ModuleAddress.root, 'a');
    runCall(modules, ModuleAddress.root.child('a'), 'b');

    expect(modules.of(ModuleAddress.root.child('a').child('b').module())).toEqual([ModuleAddress.root.child('a').child('b')]);
  });

  it('makes an instance for each key a call gives, in each instance of the module that calls it', () => {
    const modules = new ModuleInstances();
    const a = ModuleAddress.root.child('a');

    runCall(modules, ModuleAddress.root, 'a', { count: 2 });
    runCall(modules, a, 'b', { count: (caller) => (caller.path[0].key === 0 ? 1 : 2) });

    expect(modules.of(a.child('b').module()).map(String)).toEqual(['module.a[0].module.b[0]', 'module.a[1].module.b[0]', 'module.a[1].module.b[1]']);
    expect(modules.keysOf(ModuleAddress.root.child('a', 1).child('b'))).toEqual([0, 1]);
    expect(modules.keysOf(ModuleAddress.root.child('a', 1).child('c'))).toBeUndefined();
  });

  it('makes an instance for each key the for_each of a call gives, and keeps the value of each', () => {
    const modules = new ModuleInstances();
    const block = { type: 'Module', name: 'web', attributes: {}, names: {}, forEach: str('x'), position: str('x').position } as const;

    modules.expandCall(ModuleAddress.root.module(), block, read);

    expect(modules.of(ModuleAddress.root.child('web').module()).map(String)).toEqual(['module.web["a"]', 'module.web["b"]']);
    expect(modules.eachValue(ModuleAddress.root.child('web'), 'b')).toEqual(valueOf(types.string, 'two'));
    expect(modules.eachValue(ModuleAddress.root.child('other'), 'b')).toBeUndefined();
  });

  it('says which modules are called with count', () => {
    const modules = new ModuleInstances();
    modules.declare(ModuleAddress.root.child('a').module(), 'count');

    expect(modules.repetitionOf(ModuleAddress.root.child('a').module())).toBe('count');
    expect(modules.repetitionOf(ModuleAddress.root.child('b').module())).toBeUndefined();
  });
});
