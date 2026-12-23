import { describe, expect, it } from 'vitest';

import { DataAddress, DataBlockAddress, Module, ModuleAddress } from '../src/index';

describe('DataAddress.parse', () => {
  it('reads a data source at the root', () => {
    const { module, type, name } = DataAddress.parse('data.local_file.f');

    expect([module.toString(), type, name]).toEqual(['', 'local_file', 'f']);
  });

  it('reads the module instance a data source is in', () => {
    const { module, type, name } = DataAddress.parse('module.app[0].module.db["x.y"].data.local_file.f');

    expect([module.toString(), type, name]).toEqual(['module.app[0].module.db["x.y"]', 'local_file', 'f']);
  });

  it.each([
    ['an index', 'data.local_file.f[1]', 1],
    ['a key', 'data.local_file.f["a.b"]', 'a.b'],
    ['no index or key', 'data.local_file.f', undefined],
  ])('reads %s after the name as the instance', (_, written, key) => {
    expect(DataAddress.parse(written).key).toBe(key);
  });

  it.each([
    ['no name', 'data.local_file'],
    ['a part after the name', 'data.local_file.f.content'],
    ['a first word other than data', 'module.app.x.local_file.f'],
    ['a key after data', 'data[0].local_file.f'],
    ['a key after the type', 'data.local_file[0].f'],
  ])('refuses %s', (_, written) => {
    expect(() => DataAddress.parse(written)).toThrow(`Invalid address "${written}": a data source is named data, its type and its name`);
  });

  it.each([
    ['data.local_file.a b', '"a b" is not a name: a name starts with a letter or underscore, then letters, digits, underscores and dashes'],
    ['data.count.f', '"count" cannot be a type: a reference reads "count." as something else'],
    ['module.a-b c.data.local_file.f', '"a-b c" is not a name: a name starts with a letter or underscore, then letters, digits, underscores and dashes'],
  ])('refuses %s, which no configuration can spell', (input, reason) => {
    expect(() => DataAddress.parse(input)).toThrow(`Invalid address "${input}": ${reason}`);
  });
});

describe('DataAddress.toString', () => {
  it.each([
    ['at the root', new DataAddress(ModuleAddress.root, 'local_file', 'f'), 'data.local_file.f'],
    ['in a module instance', new DataAddress(ModuleAddress.root.child('app', 0).child('db', 'x.y'), 'local_file', 'f'), 'module.app[0].module.db["x.y"].data.local_file.f'],
    ['with an index', new DataAddress(ModuleAddress.root, 'local_file', 'f', 1), 'data.local_file.f[1]'],
    ['with a key that holds a quote', new DataAddress(ModuleAddress.root, 'local_file', 'f', 'say "hi"'), String.raw`data.local_file.f["say \"hi\""]`],
  ])('writes a data source %s', (_, address, written) => {
    expect(address.toString()).toBe(written);
  });

  it.each(['data.local_file.f', 'data.local_file.f[0]', 'data.local_file.f["a.b"]', 'module.app[0].module.db["x.y"].data.local_file.f["k"]'])(
    'reads back %s as it was written',
    (written) => {
      expect(DataAddress.parse(written).toString()).toBe(written);
    }
  );
});

describe('DataAddress.block', () => {
  it('gives the block of an instance in a module instance, with no key', () => {
    const block = new DataAddress(ModuleAddress.root.child('app', 0).child('db', 'x'), 'local_file', 'f', 2).block();

    expect(block).toEqual(new DataBlockAddress(ModuleAddress.root.child('app').child('db').module(), 'local_file', 'f'));
    expect(block.module.toString()).toBe('module.app.module.db');
  });
});

describe('DataAddress.unkeyed', () => {
  it('stands a block in for every instance, with no key on it or on its module', () => {
    const block = new DataBlockAddress(Module.root.child('app'), 'local_file', 'f');

    expect(DataAddress.unkeyed(block)).toEqual(new DataAddress(ModuleAddress.root.child('app'), 'local_file', 'f'));
  });
});
