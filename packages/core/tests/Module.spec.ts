import { describe, expect, it } from 'vitest';

import { ModuleAddress } from '../src/index';

const root = ModuleAddress.root.module();
const db = root.child('app').child('db');

describe('Module', () => {
  it.each([
    ['the root, as nothing', root, ''],
    ['a module in a module', db, 'module.app.module.db'],
  ])('writes %s', (_, module, written) => {
    expect(module.toString()).toBe(written);
  });

  it('gives the module that calls a module, and the name of its call', () => {
    expect([db.caller.toString(), db.name]).toEqual(['module.app', 'db']);
    expect(root.child('app').caller.isRoot()).toBe(true);
  });

  it('is as deep as the calls that lead to it', () => {
    expect([root.depth, db.depth]).toEqual([0, 2]);
  });

  it.each([
    ['caller', () => root.caller],
    ['name', () => root.name],
  ])('says it is a bug where the %s of the root module is asked for', (_, ask) => {
    expect(ask).toThrow(new Error('the root module has no call, which is a bug'));
  });

  it('stands in for every instance with no key on any call', () => {
    expect(ModuleAddress.unkeyed(db)).toEqual(ModuleAddress.root.child('app').child('db'));
    expect(ModuleAddress.unkeyed(root)).toEqual(ModuleAddress.root);
  });

  it.each([
    ['the root', root, 'x'],
    ['a module', db, 'module.app.module.db.x'],
  ])('writes a name as %s holds it', (_, module, written) => {
    expect(module.qualify('x')).toBe(written);
  });
});
