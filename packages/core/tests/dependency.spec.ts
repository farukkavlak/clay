import { describe, expect, it } from 'vitest';

import { Address } from '../src/Address';
import { covers, dependenciesCovering, dependencyOn, movedDependency } from '../src/dependency';

describe('a dependency', () => {
  it.each([
    ['every instance of its block', 'null_resource.a', 'null_resource.a[3]'],
    ['the one object of a block with no key', 'null_resource.a', 'null_resource.a'],
    ['an object in the module instance it names', 'module.m["x"].null_resource.a', 'module.m["x"].null_resource.a[0]'],
    ['an object in every instance of a module it names no key of', 'module.m.null_resource.a', 'module.m[1].null_resource.a'],
    ['an object nested under the instance it names', 'module.p[0].module.q.null_resource.a', 'module.p[0].module.q[1].null_resource.a'],
  ])('covers %s', (_, dependency, object) => {
    expect(covers(Address.parse(dependency), Address.parse(object))).toBe(true);
  });

  it.each([
    ['another block', 'null_resource.a', 'null_resource.b[0]'],
    ['another type', 'null_resource.a', 'local_file.a'],
    ['another instance of the module it names', 'module.m["x"].null_resource.a', 'module.m["y"].null_resource.a'],
    ['an object under another instance of a module it names', 'module.p[0].module.q.null_resource.a', 'module.p[1].module.q[0].null_resource.a'],
    ['an object in another module', 'module.m.null_resource.a', 'module.n.null_resource.a'],
    ['an object in a module below it', 'null_resource.a', 'module.m.null_resource.a'],
    ['an object in the root, from a module', 'module.m.null_resource.a', 'null_resource.a'],
  ])('does not cover %s', (_, dependency, object) => {
    expect(covers(Address.parse(dependency), Address.parse(object))).toBe(false);
  });
});

describe('the dependency a reader keeps', () => {
  it.each([
    ['in the root, on a block in the root', 'null_resource.a', '', 'null_resource.a'],
    ['in the root, on a block in a module', 'module.m.null_resource.a', '', 'module.m.null_resource.a'],
    ['in a module instance, on a block beside it', 'module.m.null_resource.a', 'module.m[1]', 'module.m[1].null_resource.a'],
    ['in a nested instance, on a block in the module above', 'module.p.null_resource.a', 'module.p[0].module.q[1]', 'module.p[0].null_resource.a'],
    ['in a module instance, on a block in a module below it', 'module.p.module.q.null_resource.a', 'module.p["x"]', 'module.p["x"].module.q.null_resource.a'],
    ['in a module instance, on a block in another module', 'module.n.null_resource.a', 'module.m[0]', 'module.n.null_resource.a'],
  ])('%s', (_, block, reader, dependency) => {
    expect(dependencyOn(Address.parse(block).block(), Address.parse(`${reader ? `${reader}.` : ''}null_resource.r`).module).toString()).toBe(dependency);
  });
});

describe('the dependencies covering an object', () => {
  const objects = [
    'null_resource.a[2]',
    'module.m["x"].null_resource.a',
    'module.m.null_resource.b',
    'module.p[0].module.q[1].null_resource.a',
    'module.p[1].module.q.null_resource.a[0]',
  ].map((text) => Address.parse(text));
  // Every way to spell a block of these objects, written out so a spelling dependenciesCovering forgets is still here.
  const spellings = [
    'null_resource.a',
    'null_resource.b',
    'module.m.null_resource.a',
    'module.m["x"].null_resource.a',
    'module.m["y"].null_resource.a',
    'module.m.null_resource.b',
    'module.m[0].null_resource.b',
    'module.p.module.q.null_resource.a',
    'module.p[0].module.q.null_resource.a',
    'module.p.module.q[1].null_resource.a',
    'module.p[0].module.q[1].null_resource.a',
    'module.p[1].module.q.null_resource.a',
    'module.p[1].module.q[1].null_resource.a',
  ];

  it.each(objects.map((object) => [object.toString(), object]))('are exactly the ones that cover %s', (_, object) => {
    const covering = spellings.filter((spelling) => covers(Address.parse(spelling), object));

    expect(new Set(dependenciesCovering(object).map(String))).toEqual(new Set(covering));
  });
});

describe('a moved dependency', () => {
  it.each([
    ['keeps the key of a module instance it named', 'module.m[0].null_resource.a', 'module.n[2].null_resource.b[1]', 'module.n[2].null_resource.b'],
    ['names no key of a module it named none of', 'module.m.null_resource.a', 'module.n[2].null_resource.b', 'module.n.null_resource.b'],
    ['names no key below the depth it had', 'null_resource.a', 'module.n[2].null_resource.b', 'module.n.null_resource.b'],
  ])('%s', (_, dependency, to, moved) => {
    expect(movedDependency(Address.parse(dependency), Address.parse(to)).toString()).toBe(moved);
  });
});
