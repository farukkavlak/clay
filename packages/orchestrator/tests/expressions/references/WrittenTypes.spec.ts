import { Type, types } from '@clay/provider';
import { Address, BlockAddress, DataAddress, DataBlockAddress, EVERY_ITEM, Module, ModuleAddress } from '@clay/core';
import { DataReference, ModuleOutputReference, parseReference, ResourceReference, spell } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { Instances } from '../../../src/instances/Instances';
import { ModuleInstances } from '../../../src/instances/ModuleInstances';
import { WrittenTypes } from '../../../src/expressions/references/WrittenTypes';
import { ScopeManager } from '../../../src/config/ScopeManager';
import { Versions } from '../../../src/values/Versions';
import { blockKey, dataBlockKey } from '../../../src/keys';
import { dataBlock, outputBlock, resourceBlock, steps, str } from '../../ast';
import { schemasOf } from '../../schemas';

const position = { file: 'main.clay', line: 1, column: 1 };

const schemas = schemasOf([['random_string', { id: { type: types.string, computed: true }, length: { type: types.number, required: true } }]]);

/** Every block is declared at load, with what it is given. */
const declaring = (type: string, name: string, attributes = {}) => {
  const scopes = new ScopeManager(new Versions());
  const context = new BlockAddress(Module.root, type, name);
  scopes.declareBlock(blockKey(context), { block: resourceBlock(type, name, attributes), context });
  return scopes;
};

const typeOf = (instances: Instances, ...path: (string | number)[]) =>
  new WrittenTypes(declaring('random_string', 's'), schemas, instances, new ModuleInstances()).typeOf(
    parseReference(steps('random_string', 's', ...path)) as ResourceReference,
    ModuleAddress.root,
    position
  );

describe('the type a resource reference will have, read before any instance exists', () => {
  it('is an object of every attribute and its type where the reference names no attribute', () => {
    expect(typeOf(new Instances())).toEqual({ type: types.object({ id: types.string, length: types.number }), sensitive: [], from: [], path: [], notNull: true });
  });

  it('is the same object for one instance named by its index, with the steps after it left to take', () => {
    const instances = new Instances();
    instances.declare(blockKey(new Address(ModuleAddress.root, 'random_string', 's').block()), 'count');

    expect(typeOf(instances, 0)).toEqual({ type: types.object({ id: types.string, length: types.number }), sensitive: [], from: [], path: [], notNull: true });
    expect(typeOf(instances, 0, 'length', 'x')).toEqual({ type: types.number, sensitive: [], from: [], path: steps('x') });
  });

  it.each([
    ['count', types.list(types.object({ id: types.string, length: types.number }))],
    ['for_each', types.map(types.object({ id: types.string, length: types.number }))],
  ] as const)('is every instance of that object, with %s, where the reference names no instance', (repetition, type) => {
    const instances = new Instances();
    instances.declare(blockKey(new Address(ModuleAddress.root, 'random_string', 's').block()), repetition);

    expect(typeOf(instances)).toEqual({ type, sensitive: [], from: [], path: [], notNull: true });
  });

  it('refuses an attribute the schema does not have', () => {
    expect(() => typeOf(new Instances(), 'nope')).toThrow('random_string has no attribute "nope"');
  });
});

describe('the marks a resource reference will have, read before any instance exists', () => {
  const marked = schemasOf([['secret_string', { value: { type: types.string, computed: true, sensitive: true }, length: { type: types.number, required: true } }]]);

  const marksOf = (instances: Instances, ...path: (string | number)[]) =>
    new WrittenTypes(declaring('secret_string', 's'), marked, instances, new ModuleInstances()).typeOf(
      parseReference(steps('secret_string', 's', ...path)) as ResourceReference,
      ModuleAddress.root,
      position
    ).sensitive;

  it('is the whole attribute the schema marks', () => {
    expect(marksOf(new Instances(), 'value')).toEqual([[]]);
    expect(marksOf(new Instances(), 'length')).toEqual([]);
  });

  it('is the attribute the schema marks, in the whole instance', () => {
    expect(marksOf(new Instances())).toEqual([['value']]);
  });

  it.each(['count', 'for_each'] as const)('is the attribute the schema marks under every instance, with %s, where the reference names none', (repetition) => {
    const instances = new Instances();
    instances.declare(blockKey(new Address(ModuleAddress.root, 'secret_string', 's').block()), repetition);

    expect(marksOf(instances)).toEqual([[EVERY_ITEM, 'value']]);
  });
});

describe('the marks a data source reference will have, read before any instance exists', () => {
  const marked = schemasOf([], [['secret_file', { value: { type: types.string, computed: true, sensitive: true }, path: { type: types.string, required: true } }]]);

  const scopes = new ScopeManager(new Versions());
  scopes.declareBlock(dataBlockKey(new DataAddress(ModuleAddress.root, 'secret_file', 'f').block()), {
    block: dataBlock('secret_file', 'f'),
    context: new DataBlockAddress(Module.root, 'secret_file', 'f'),
  });

  const marksOf = (instances: Instances, ...path: (string | number)[]) =>
    new WrittenTypes(scopes, marked, instances, new ModuleInstances()).typeOf(
      parseReference(steps('data', 'secret_file', 'f', ...path)) as DataReference,
      ModuleAddress.root,
      position
    ).sensitive;

  it('is the whole attribute the schema marks', () => {
    expect(marksOf(new Instances(), 'value')).toEqual([[]]);
    expect(marksOf(new Instances(), 'path')).toEqual([]);
  });

  it('is the attribute the schema marks, in the whole instance', () => {
    expect(marksOf(new Instances())).toEqual([['value']]);
  });

  it.each(['count', 'for_each'] as const)('is the attribute the schema marks under every instance, with %s, where the reference names none', (repetition) => {
    const instances = new Instances();
    instances.declare(dataBlockKey(new DataAddress(ModuleAddress.root, 'secret_file', 'f').block()), repetition);

    expect(marksOf(instances)).toEqual([[EVERY_ITEM, 'value']]);
  });
});

const SIZE = outputBlock('size', str('1'), true);
const NAME = outputBlock('name', str('n'));

const outputOf = (repetition: 'count' | 'for_each' | undefined, ...path: (string | number)[]) => {
  const scopes = new ScopeManager(new Versions());
  scopes.declareOutputs(
    ModuleAddress.root.child('n').module(),
    new Map<string, Type>([
      ['size', types.number],
      ['name', types.string],
    ]),
    new Map([
      ['size', SIZE],
      ['name', NAME],
    ])
  );
  const modules = new ModuleInstances();
  if (repetition) modules.declare(ModuleAddress.root.child('n').module(), repetition);

  return new WrittenTypes(scopes, schemasOf(), new Instances(), modules).typeOf(
    parseReference(steps('module', 'n', ...path)) as ModuleOutputReference,
    ModuleAddress.root,
    position
  );
};

const outputMarksOf = (repetition: 'count' | 'for_each' | undefined, ...path: (string | number)[]) => outputOf(repetition, ...path).sensitive;

describe('the marks a module output reference will have, read before any instance exists', () => {
  it('is the whole output written sensitive', () => {
    expect(outputMarksOf(undefined, 'size')).toEqual([[]]);
    expect(outputMarksOf(undefined, 'name')).toEqual([]);
  });

  it('is the output written sensitive, in the whole instance', () => {
    expect(outputMarksOf(undefined)).toEqual([['size']]);
  });

  it.each(['count', 'for_each'] as const)('is the output written sensitive under every instance, with %s, where the reference names none', (repetition) => {
    expect(outputMarksOf(repetition)).toEqual([[EVERY_ITEM, 'size']]);
  });

  it('says it is a bug where the module declares no such output, which the graph refuses first', () => {
    expect(() => outputOf(undefined, 'nope')).toThrow(new Error('module.n has no output "nope", which is a bug'));
  });
});

describe('the values whose marks a reference takes, read before any instance exists', () => {
  const LENGTH = str('4');
  const block = { context: new BlockAddress(Module.root, 'random_string', 's'), declaration: spell(resourceBlock('random_string', 's')), held: expect.any(Function) };

  const sourcesOf = (repetition: 'count' | 'for_each' | undefined, ...path: (string | number)[]) => {
    const instances = new Instances();
    if (repetition) instances.declare(blockKey(new Address(ModuleAddress.root, 'random_string', 's').block()), repetition);

    return new WrittenTypes(declaring('random_string', 's', { length: LENGTH }), schemas, instances, new ModuleInstances()).typeOf(
      parseReference(steps('random_string', 's', ...path)) as ResourceReference,
      ModuleAddress.root,
      position
    ).from;
  };

  it('is the value a resource is given for the attribute named, and none for one it is not given', () => {
    expect(sourcesOf(undefined, 'length')).toEqual([{ value: LENGTH, ...block, at: [] }]);
    expect(sourcesOf(undefined, 'id')).toEqual([]);
  });

  it('is each value a resource is given, at its attribute, in the whole instance', () => {
    expect(sourcesOf(undefined)).toEqual([{ value: LENGTH, ...block, at: ['length'] }]);
  });

  it('is each value a resource is given, under every instance where the reference names none', () => {
    expect(sourcesOf('count')).toEqual([{ value: LENGTH, ...block, at: [EVERY_ITEM, 'length'] }]);
  });

  it('is the value of the output named', () => {
    expect(outputOf(undefined, 'name').from).toEqual([{ value: NAME.value, context: Module.root.child('n'), declaration: spell(NAME), held: expect.any(Function), at: [] }]);
  });

  it('is the value of each output, at its name, in the whole instance and under every instance', () => {
    const call = Module.root.child('n');

    expect(outputOf(undefined).from.map(({ at }) => at)).toEqual([['size'], ['name']]);
    expect(outputOf('count').from).toEqual([
      { value: SIZE.value, context: call, declaration: spell(SIZE), held: expect.any(Function), at: [EVERY_ITEM, 'size'] },
      { value: NAME.value, context: call, declaration: spell(NAME), held: expect.any(Function), at: [EVERY_ITEM, 'name'] },
    ]);
  });
});
