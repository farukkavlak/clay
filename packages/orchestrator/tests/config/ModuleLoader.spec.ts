import { ConfigError } from '@clay/parser';
import { describe, expect, it } from 'vitest';

import { InMemoryFiles } from '../../src/config/ConfigFiles';
import { ModuleLoader } from '../../src/config/ModuleLoader';
import { ScopeManager } from '../../src/config/ScopeManager';
import { Versions } from '../../src/values/Versions';

describe('ModuleLoader', () => {
  it('lists resources in the order they are written, those of a module where it is called', () => {
    const files = new InMemoryFiles({
      'main.clay': 'resource "null_resource" "first" {}\nmodule "a" { source = "./a" }\nresource "null_resource" "last" {}',
      'a/main.clay': 'resource "null_resource" "x" {}\nmodule "b" { source = "./b" }\nresource "null_resource" "z" {}',
      'a/b/main.clay': 'resource "null_resource" "y" {}',
    });

    const { resources } = new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree();

    expect(resources.map((resource) => resource.address.toString())).toEqual([
      'null_resource.first',
      'module.a.null_resource.x',
      'module.a.module.b.null_resource.y',
      'module.a.null_resource.z',
      'null_resource.last',
    ]);
  });

  it('reads every .clay file of a directory, in the order of their names', () => {
    const files = new InMemoryFiles({
      'main.clay': 'module "a" { source = "./a" }',
      'b.clay': 'resource "null_resource" "b" {}',
      'a/z.clay': 'resource "null_resource" "z" {}',
      'a/y.clay': 'resource "null_resource" "y" {}',
    });

    const { resources } = new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree();

    expect(resources.map((resource) => resource.address.toString())).toEqual(['null_resource.b', 'module.a.null_resource.y', 'module.a.null_resource.z']);
  });

  it('skips a hidden file and a file that is not .clay', () => {
    const files = new InMemoryFiles({
      'main.clay': 'resource "null_resource" "a" {}',
      '.draft.clay': 'resource "null_resource" "hidden" {}',
      'notes.txt': 'not a configuration',
    });

    const { resources } = new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree();

    expect(resources.map((resource) => resource.address.toString())).toEqual(['null_resource.a']);
  });

  it.each([
    ['none', {}],
    ['only a hidden one', { '.main.clay': 'resource "null_resource" "x" {}' }],
    ['only one in a directory below', { 'a/main.clay': 'resource "null_resource" "x" {}' }],
  ])('refuses a root with no .clay file, %s', (_, held) => {
    expect(() => new ModuleLoader(new InMemoryFiles(held), new ScopeManager(new Versions())).loadModuleTree()).toThrow(/^no \.clay file in the directory$/);
  });

  it('refuses a module whose directory has no .clay file, at its source', () => {
    const files = new InMemoryFiles({ 'main.clay': 'module "a" {\n  source = "./a"\n}', 'a/notes.txt': '' });

    const load = () => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree();

    expect(load).toThrow(ConfigError);
    expect(load).toThrow(
      expect.objectContaining({ message: 'module "a" has no .clay file in directory "a"', position: { file: 'main.clay', line: 2, column: 12 }, block: 'module "a"' })
    );
  });

  it('refuses a module with no source, at the block', () => {
    const files = new InMemoryFiles({ 'main.clay': 'module "a" {}' });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(
      expect.objectContaining({
        message: 'Module "a" is missing a valid "source" attribute.',
        position: { file: 'main.clay', line: 1, column: 1 },
        block: 'module "a"',
      })
    );
  });

  it.each([
    ['a bare name', 'app'],
    ['a registry address', 'hashicorp/consul/aws'],
    ['a remote address', 'git::https://example.com/app.git'],
    ['an absolute path', '/srv/modules/app'],
    ['a directory without its slash', '.'],
    ['a parent without its slash', '..'],
    ['an absolute path with ./ inside it', '/srv/./app'],
    // Paths are joined with forward slashes, so a backslash would be part of a directory name.
    ['a path with a backslash', String.raw`.\app`],
  ])('refuses %s as a source, at the source', (_, source) => {
    const files = new InMemoryFiles({ 'main.clay': `module "app" { source = ${JSON.stringify(source)} }`, 'app/main.clay': '' });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(
      expect.objectContaining({
        message: `module "app" has source "${source}", which is not a local path: a source starts with ./ or ../`,
        position: { file: 'main.clay', line: 1, column: 25 },
        block: 'module "app"',
      })
    );
  });

  it('refuses a source with a NUL character, at the source', () => {
    const files = new InMemoryFiles({ 'main.clay': String.raw`module "app" { source = "./a\u0000b" }` });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(
      expect.objectContaining({
        message: 'module "app" has a NUL character in its source, which no path holds',
        position: { file: 'main.clay', line: 1, column: 25 },
        block: 'module "app"',
      })
    );
  });

  it('refuses a root module whose source is the directory it is in', () => {
    const files = new InMemoryFiles({ 'main.clay': 'module "self" { source = "./" }' });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(/^Module source cycle detected: \. -> \.$/);
  });

  it.each([
    ['by its name', '../a'],
    ['with a trailing slash', './'],
  ])('refuses a module whose source is its own directory, spelled %s, at the source in that module', (_, source) => {
    const files = new InMemoryFiles({ 'main.clay': 'module "a" { source = "./a" }', 'a/main.clay': `module "self" { source = "${source}" }` });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(
      expect.objectContaining({
        message: 'Module source cycle detected: . -> a -> a',
        position: { file: 'a/main.clay', line: 1, column: 26 },
        block: 'module "self"',
        module: 'module.a',
      })
    );
  });

  it('refuses an input to a module that declares no variable at all, at the input', () => {
    const files = new InMemoryFiles({ 'main.clay': 'module "a" { source = "./a" content = "x" }', 'a/main.clay': 'resource "null_resource" "x" {}' });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(
      expect.objectContaining({
        message: 'module "a" has no variable "content"',
        position: { file: 'main.clay', line: 1, column: 29 },
        block: 'module "a"',
      })
    );
  });

  it('refuses an input a module gives to a module it calls, in the module that calls it', () => {
    const files = new InMemoryFiles({ 'main.clay': 'module "a" { source = "./a" }', 'a/main.clay': 'module "b" { source = "./b" content = "x" }', 'a/b/main.clay': '' });

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(
      expect.objectContaining({
        message: 'module "b" has no variable "content"',
        position: { file: 'a/main.clay', line: 1, column: 29 },
        block: 'module "b"',
        module: 'module.a',
      })
    );
  });

  it('refuses a listed file it cannot find', () => {
    const none = new InMemoryFiles({});
    const files = { list: () => ['main.clay'], read: (file: string) => none.read(file) };

    expect(() => new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree()).toThrow(/^main\.clay is listed but not found$/);
  });

  // Spreading every resource into one call would overflow the stack on a large module.
  // Parsing 200,000 blocks takes seconds alone and longer beside the rest of the suite.
  it('loads a large module two levels down', () => {
    const count = 200_000;
    const big = Array.from({ length: count }, (_, i) => `resource "null_resource" "r${i}" {}`).join('\n');
    const files = new InMemoryFiles({ 'main.clay': 'module "a" { source = "./a" }', 'a/main.clay': 'module "big" { source = "./big" }', 'a/big/main.clay': big });

    const { resources } = new ModuleLoader(files, new ScopeManager(new Versions())).loadModuleTree();

    expect(resources).toHaveLength(count);
    expect(resources[0].address.toString()).toBe('module.a.module.big.null_resource.r0');
    expect(resources.at(-1)?.address.toString()).toBe(`module.a.module.big.null_resource.r${count - 1}`);
  }, 30_000);

  it('reads a module two blocks call once per load, so a file changed between them is loaded as it was first read', () => {
    let reads = 0;
    const changing = {
      list: (dir: string) => (dir === '.' ? ['main.clay'] : ['m.clay']),
      read: (file: string) => (file === 'main.clay' ? 'module "a" { source = "./m" }\nmodule "b" { source = "./m" }' : `resource "null_resource" "v${++reads}" {}`),
    };
    const loader = new ModuleLoader(changing, new ScopeManager(new Versions()));

    const first = loader.loadModuleTree();
    const second = loader.loadModuleTree();

    expect(first.resources.map((resource) => resource.address.toString())).toEqual(['module.a.null_resource.v1', 'module.b.null_resource.v1']);
    expect(second.resources.map((resource) => resource.address.toString())).toEqual(['module.a.null_resource.v2', 'module.b.null_resource.v2']);
  });
});
