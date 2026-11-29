import { describe, expect, it } from 'vitest';

import { ConfigError, parseModule } from '../src';

const parse = (...contents: string[]) => parseModule(contents.map((content, index) => ({ file: `${index}.clay`, content })));

const errorOf = (...contents: string[]): ConfigError => {
  try {
    parse(...contents);
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected the source to be refused');
};

const MAP = 'providers maps a provider to its npm package, as in providers = { cloud = "clay-provider-cloud" }';

describe('Parser - providers of clay', () => {
  it('reads each provider with its package, where they are written', () => {
    expect(parse('clay {\n  providers = {\n    cloud = "clay-cloud"\n    git = "@acme/clay-git.2"\n  }\n}')).toMatchObject([
      {
        type: 'Providers',
        packages: [
          { provider: { value: 'cloud', position: { line: 3, column: 5 } }, package: { value: 'clay-cloud', position: { line: 3, column: 13 } } },
          { provider: { value: 'git', position: { line: 4, column: 5 } }, package: { value: '@acme/clay-git.2', position: { line: 4, column: 11 } } },
        ],
      },
    ]);
  });

  it('stands beside a backend in one block', () => {
    expect(parse('clay {\n  providers = {}\n  backend "local" {}\n}')).toMatchObject([{ type: 'Backend' }, { type: 'Providers', packages: [] }]);
  });

  it('refuses it twice in two files, at the second', () => {
    const error = errorOf('clay {\n  providers = {}\n}', 'clay {\n  providers = {}\n}');

    expect(error.message).toBe('providers of clay is declared twice, first on 0.clay line 2');
    expect(error.position).toMatchObject({ file: '1.clay', line: 2 });
  });

  it.each([
    ['a value that is no map', '"clay-cloud"', MAP, 15],
    ['a package that is no string', '{ cloud = 1 }', MAP, 25],
    ['a map with a reference in it', '{ cloud = var.p }', 'providers of clay is a constant, so it cannot hold var.p', 25],
    ['a quoted provider', '{ "cloud" = "clay-cloud" }', 'providers names each provider without quotes', 17],
    ['a dotted provider', '{ cloud.west = "clay-cloud" }', "Expect '=' after key in map.", 22],
    ['a provider no configuration can name', '{ true = "clay-cloud" }', 'Expect key in map.', 17],
    ['a relative path', '{ cloud = "./cloud" }', '"./cloud" is not the name of an npm package', 25],
    ['an absolute path', '{ cloud = "/cloud" }', '"/cloud" is not the name of an npm package', 25],
    ['a file of a package', '{ cloud = "clay-cloud/inner" }', '"clay-cloud/inner" is not the name of an npm package', 25],
    ['an empty name', '{ cloud = "" }', '"" is not the name of an npm package', 25],
    ['a name with a line after it', String.raw`{ cloud = "clay-cloud\n" }`, '"clay-cloud\n" is not the name of an npm package', 25],
    ['a URL of Node', '{ cloud = "node:fs" }', '"node:fs" is not the name of an npm package', 25],
    ['a module of Node', '{ cloud = "fs" }', '"fs" is a module of Node, not an npm package', 25],
  ])('refuses %s', (_title, value, message, column) => {
    const error = errorOf(`clay {\n  providers = ${value}\n}`);

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 2, column });
  });
});
