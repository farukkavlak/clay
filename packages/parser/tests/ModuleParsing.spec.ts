import { ExactNumber } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { ModuleBlock } from '../src/ast';
import { Lexer } from '../src/Lexer';
import { Parser } from '../src/Parser';
import { steps } from './steps';

function makeParser(input: string): Parser {
  const lexer = new Lexer(input, 'main.clay');
  return new Parser(lexer.tokenize());
}

describe('Clay Parser - Modules', () => {
  it('should parse a simple module block', () => {
    const input = `
      module "vpc" {
        source = "./modules/vpc"
        env = "dev"
      }
    `;
    const parser = makeParser(input);
    const result = parser.parse();

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      type: 'Module',
      name: 'vpc',
      attributes: {
        source: { type: 'String', value: './modules/vpc' },
        env: { type: 'String', value: 'dev' },
      },
    });
  });

  it('should parse module with multiple attributes', () => {
    const input = `
      module "app" {
        source = "./modules/app"
        instances = 3
        enabled = true
      }
    `;
    const parser = makeParser(input);
    const result = parser.parse();

    expect((result[0] as ModuleBlock).attributes).toMatchObject({
      source: { type: 'String', value: './modules/app' },
      instances: { type: 'Number', value: ExactNumber.parse('3') },
      enabled: { type: 'Boolean', value: true },
    });
  });

  it('should parse module with variable references', () => {
    const input = `
      module "db" {
        source = "./modules/db"
        vpc_id = module.vpc.id
      }
    `;
    const parser = makeParser(input);
    const result = parser.parse();

    expect((result[0] as ModuleBlock).attributes.vpc_id).toMatchObject({
      type: 'Reference',
      value: steps('module', 'vpc', 'id'),
    });
  });

  it('should throw on missing module name', () => {
    const input = `module { source = "./x" }`;
    const parser = makeParser(input);
    expect(() => parser.parse()).toThrow('Expect module name string');
  });

  it('should allow empty module block', () => {
    const input = `module "empty" {}`;
    const parser = makeParser(input);
    const result = parser.parse();
    expect(result).toHaveLength(1);
    expect((result[0] as ModuleBlock).attributes).toEqual({});
  });

  it('reads a provider alias in a key of providers', () => {
    const [module] = makeParser('module "m" {\n  providers = { cfg.west = cfg.us, cfg = cfg }\n}').parse() as ModuleBlock[];

    expect(module.providers).toMatchObject([
      { name: 'cfg', alias: 'west', to: { name: 'cfg', alias: 'us' }, position: { line: 2, column: 17 } },
      { name: 'cfg', to: { name: 'cfg' }, position: { line: 2, column: 36 } },
    ]);
    expect(module.providers?.map((pass) => Object.hasOwn(pass, 'alias'))).toEqual([true, false]);
  });

  it('reads a dotted key whose provider is named for', () => {
    const [module] = makeParser('module "m" { providers = { for.west = for.us } }').parse() as ModuleBlock[];

    expect(module.providers).toMatchObject([{ name: 'for', alias: 'west', to: { name: 'for', alias: 'us' } }]);
  });

  it.each([
    ['another argument of a module call', 'module "m" { tags = { cfg.west = 1 } }'],
    ['a map inside providers', 'module "m" { providers = { cfg = { cfg.west = cfg } } }'],
    ['a map in parentheses', 'module "m" { providers = ({ cfg.west = cfg }) }'],
    ['providers of another block', 'resource "t" "n" { providers = { cfg.west = cfg } }'],
    ['a map after providers', 'module "m" {\n  providers = { cfg.west = cfg }\n  tags = { cfg.west = 1 }\n}'],
    ['a map where providers holds no map', 'module "m" {\n  providers = cfg.us\n  tags = { cfg.west = 1 }\n}'],
  ])('refuses a dotted key in %s', (_, source) => {
    expect(() => makeParser(source).parse()).toThrow("Expect '=' after key in map.");
  });
});
