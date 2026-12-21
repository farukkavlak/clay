import { Address, BlockAddress, Module, ModuleAddress } from '@clay/core';
import { AttributeValue, ReferenceNode, Statement } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { ProviderRegistry } from '../../src/providers/ProviderRegistry';
import { DependencyGraphBuilder } from '../../src/graph/DependencyGraphBuilder';
import { resourceDependencies } from '../../src/graph/nodes';
import { LoadedModule, LoadedResource } from '../../src/config/ModuleLoader';
import { Instances } from '../../src/instances/Instances';
import { blockKey, callKey, ModuleCall, variableKey } from '../../src/keys';
import { ModuleInstances } from '../../src/instances/ModuleInstances';
import { ReferenceScanner } from '../../src/expressions/references/ReferenceScanner';
import { moduleBlock, ref, resourceBlock, steps, str, variableBlock } from '../ast';

function moduleAt(names: string[]): ModuleAddress {
  return names.reduce((module, name) => module.child(name), ModuleAddress.root);
}

function resource(name: string, attributes: Record<string, AttributeValue> = {}, modulePath: string[] = []): LoadedResource {
  const address = new BlockAddress(moduleAt(modulePath).module(), 'resource', name);
  return { address, block: resourceBlock('resource', name, attributes) };
}

function module(modulePath: string[], program: Statement[]): LoadedModule {
  return { address: moduleAt(modulePath).module(), program };
}

describe('DependencyGraphBuilder', () => {
  const instances = new Instances();
  const modules = new ModuleInstances();
  const builder = new DependencyGraphBuilder(new ReferenceScanner(modules), instances, modules, new ProviderRegistry());

  it('runs a resource after the one it reads from', () => {
    const main = resource('main', { id: ref('resource', 'dep', 'id') });

    const graph = builder.buildExecutionGraph([main, resource('dep')], []);

    expect(graph.topologicalSort()).toEqual([['resource.dep'], ['resource.main']]);
  });

  it('keeps resources that do not read from each other in one layer', () => {
    const graph = builder.buildExecutionGraph([resource('a'), resource('b')], []);

    expect(graph.topologicalSort()).toEqual([['resource.a', 'resource.b']]);
  });

  it('runs a module output after the resource it reads from', () => {
    const modules = [
      module([], [moduleBlock('app', { source: str('./app') })]),
      {
        address: ModuleAddress.root.child('app').module(),
        program: [{ type: 'Output', name: 'ip', value: { type: 'Reference', value: steps('resource', 'instance', 'ip') } }],
      },
    ] as LoadedModule[];

    const graph = builder.buildExecutionGraph([resource('instance', {}, ['app'])], modules);

    expect(graph.topologicalSort()).toEqual([['module:app'], ['module.app.resource.instance'], ['module.app.outputs:ip']]);
  });

  it('rejects a reference to a resource the config does not declare', () => {
    const main = resource('main', { id: ref('resource', 'typo', 'id') });

    expect(() => builder.buildExecutionGraph([main], [])).toThrow('"resource.typo" is not declared in the configuration');
  });

  // A string may hold several references, so the error points at the missing one.
  it('points at the missing reference, not at the template it sits in', () => {
    const typo: ReferenceNode = { type: 'Reference', value: steps('resource', 'typo', 'id'), position: { file: 'main.clay', line: 3, column: 9 } };
    const main = resource('main', { line: { type: 'Template', value: ['id ', typo], position: { file: 'main.clay', line: 3, column: 1 } } });

    expect(() => builder.buildExecutionGraph([main], [])).toThrow(expect.objectContaining({ position: typo.position }));
  });

  // A hand-built value may have no position; the enclosing value supplies one.
  it('places a missing reference with no position at the value it sits in', () => {
    const at = { file: 'main.clay', line: 3, column: 1 };
    const typo = { type: 'Reference', value: steps('resource', 'typo', 'id') } as ReferenceNode;
    const main = resource('main', { line: { type: 'Template', value: ['id ', typo], position: at } });

    expect(() => builder.buildExecutionGraph([main], [])).toThrow(expect.objectContaining({ position: at }));
  });

  it('runs a variable after the resource its default reads', () => {
    const root = module([], [variableBlock('id', { default: ref('resource', 'dep', 'id') })]);

    const graph = builder.buildExecutionGraph([resource('dep')], [root]);

    expect(graph.topologicalSort()).toEqual([['resource.dep'], ['vars:id']]);
  });

  // A resource's key is its address, so the keys must differ for a variable with a similar name.
  it('keeps a variable and a resource whose address reads like one apart', () => {
    const address = new BlockAddress(Module.root, 'vars', 'x');
    const named: LoadedResource = { address, block: resourceBlock('vars', 'x', {}) };
    const root = module([], [variableBlock('x', { default: str('1') })]);

    const graph = builder.buildExecutionGraph([named], [root]);

    const kinds = graph
      .topologicalSort()
      .flat()
      .map((key) => graph.getNode(key).kind)
      .sort();

    expect(kinds).toEqual(['resource', 'variable']);
  });

  // The call creates the module's instances, so everything in the module runs after it.
  it('runs everything in a module after the call that makes its instances, a call in it too', () => {
    const root = module([], [moduleBlock('m', { source: str('./m') })]);
    const child = module(['m'], [moduleBlock('n', { source: str('./n') }), variableBlock('v', { default: str('1') })]);
    const grandchild = module(['m', 'n'], []);

    const graph = builder.buildExecutionGraph([resource('a'), resource('b', {}, ['m']), resource('c', {}, ['m', 'n'])], [root, child, grandchild]);

    expect(graph.topologicalSort()).toEqual([['resource.a', 'module:m'], ['module.m.resource.b', 'module.m.module:n', 'module.m.vars:v'], ['module.m.module.n.resource.c']]);
    expect(graph.getNode(callKey(ModuleAddress.root.child('m').child('n').module()))).toMatchObject({
      kind: 'module',
      module: ModuleAddress.root.child('m').module(),
      block: { name: 'n' },
    });
  });

  it('reads a module input where the module is called and hands it to the resource inside', () => {
    const root = module([], [moduleBlock('m', { source: str('./m'), text: ref('resource', 'dep', 'id') })]);
    const child = module(['m'], []);
    const inner = resource('inner', { content: ref('var', 'text') }, ['m']);

    const graph = builder.buildExecutionGraph([resource('dep'), inner], [root, child]);

    expect(graph.topologicalSort()).toEqual([['resource.dep', 'module:m'], ['module.m.vars:text'], ['module.m.resource.inner']]);
    expect(graph.getNode(variableKey(ModuleAddress.root.child('m').module(), 'text'))).toMatchObject({ kind: 'variable', context: new ModuleCall(ModuleAddress.root.child('m')) });
  });

  it('lists the resources a resource reads from, looking through a module input', () => {
    const root = module([], [moduleBlock('m', { source: str('./m'), text: ref('resource', 'dep', 'id') })]);
    const child = module(['m'], []);
    const inner = resource('inner', { content: ref('var', 'text'), other: ref('resource', 'peer', 'id') }, ['m']);

    const graph = builder.buildExecutionGraph([resource('dep'), resource('peer', {}, ['m']), inner], [root, child]);

    const read = (address: Address) => resourceDependencies(graph, blockKey(address.block())).map(String);
    expect(read(new Address(ModuleAddress.root.child('m'), 'resource', 'inner'))).toEqual(['module.m.resource.peer', 'resource.dep']);
    expect(read(new Address(ModuleAddress.root, 'resource', 'dep'))).toEqual([]);
  });

  it('lets the input passed to a module win over the default declared inside it', () => {
    const passed = str('passed');
    const declared = str('declared');
    const child = module(['m'], [variableBlock('text', { default: declared })]);
    const root = module([], [moduleBlock('m', { source: str('./m'), text: passed })]);

    const graph = builder.buildExecutionGraph([], [child, root]);

    expect(graph.getNode(variableKey(ModuleAddress.root.child('m').module(), 'text'))).toMatchObject({ value: passed });
  });

  it('names the module and the output when the output does not exist', () => {
    const main = resource('main', { id: ref('module', 'vars', 'missing') });

    expect(() => builder.buildExecutionGraph([main], [module([], []), module(['vars'], [])])).toThrow('module "vars" has no output "missing"');
  });

  it('says when the module itself is not declared', () => {
    const main = resource('main', { id: ref('module', 'nope', 'o') });

    expect(() => builder.buildExecutionGraph([main], [module([], [])])).toThrow('module "nope" is not declared');
  });
});
