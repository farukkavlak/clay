import { ModuleAddress } from '@clay/core';
import { ConfigError, DataBlock, ModuleBlock, ProviderChoice, ProviderPass, ResourceBlock, spell, spellProvider, Statement } from '@clay/parser';

import { notKnown } from '../fromPackage';
import { withPlace } from '../place';
import { LoadedModule } from './ModuleLoader';

/** The name of the provider that handles a block's type. */
export type HandlerOf = (block: ResourceBlock | DataBlock) => string;

/** The calls that make the modules, by the address of the module each makes. */
function callsByModule(loadedModules: LoadedModule[]): (module: ModuleAddress) => ModuleBlock {
  const calls = new Map<string, ModuleBlock>();
  for (const { address, program } of loadedModules) for (const stmt of program) if (stmt.type === 'Module') calls.set(address.child(stmt.name).toString(), stmt);

  return (module) => {
    const call = calls.get(module.toString());
    if (call === undefined) throw new Error(`no call makes ${module}, which is a bug`);

    return call;
  };
}

const aliased = (choices: readonly { name: string; alias?: string }[]): Set<string> =>
  new Set(choices.flatMap(({ name, alias }) => (alias === undefined ? [] : [spellProvider(name, alias)])));

/** The aliases a module may name: the root's are its provider blocks', and a module's are what its call passes. */
class Aliases {
  private readonly names: ReadonlySet<string>;
  private readonly call: ModuleBlock | undefined;

  constructor({ address, program }: LoadedModule, callOf: (module: ModuleAddress) => ModuleBlock) {
    this.call = address.isRoot() ? undefined : callOf(address);
    this.names = aliased(this.call ? (this.call.providers ?? []) : program.flatMap((stmt) => (stmt.type === 'Provider' ? [{ name: stmt.name, alias: stmt.alias?.value }] : [])));
  }

  /** What is wrong with a choice, if anything. The default instance needs no declaration. */
  problemOf(choice: ProviderChoice, chooser: string): string | undefined {
    const { name, alias } = choice;
    if (alias === undefined || this.names.has(spellProvider(name, alias))) return undefined;

    const chosen = `${chooser} ${spellProvider(name, alias)}`;
    if (!this.call) return `${chosen}, which this module does not declare`;
    return `${chosen}, which ${spell(this.call)} is not passed; its call passes one with providers = { ${name}.${alias} = ... }`;
  }
}

/** What is wrong with the instance a block chooses, if anything. */
function problemOf(block: ResourceBlock | DataBlock, choice: ProviderChoice, aliases: Aliases, handlerOf: HandlerOf): string | undefined {
  const handler = handlerOf(block);
  const type = block.type === 'Resource' ? block.resourceType : block.dataSourceType;
  if (choice.name !== handler) return `provider "${choice.name}" does not handle "${type}"; provider "${handler}" does`;

  return aliases.problemOf(choice, `${spell(block)} names`);
}

/** After the schemas, which refuse a type no provider has. A wrong choice is refused where it is written. */
export function checkProviderChoices(loadedModules: LoadedModule[], handlerOf: HandlerOf): void {
  const callOf = callsByModule(loadedModules);

  for (const module of loadedModules) {
    const aliases = new Aliases(module, callOf);

    for (const stmt of module.program) {
      if ((stmt.type !== 'Resource' && stmt.type !== 'Data') || !stmt.provider) continue;

      const { position } = stmt.provider;
      const problem = problemOf(stmt, stmt.provider, aliases, handlerOf);
      if (problem !== undefined) throw withPlace(new ConfigError(problem, position), position, spell(stmt), module.address);
    }
  }
}

/** What is wrong with what a call passes, if anything, and where: the caller gives only what it has. */
function passProblem({ name, to, position }: ProviderPass, aliases: Aliases, providers: ProviderNames): ConfigError | undefined {
  if (!providers.has(name)) return new ConfigError(`No provider is named "${name}"${notKnown(name, providers.names())}`, position);

  const problem = aliases.problemOf(to, 'providers passes');
  return problem === undefined ? undefined : new ConfigError(problem, to.position);
}

/** The instances a module's blocks and calls name. */
function choicesIn(program: Statement[]): ProviderChoice[] {
  return program.flatMap((stmt) => {
    if (stmt.type === 'Module') return (stmt.providers ?? []).map(({ to }) => to);
    if (stmt.type === 'Resource' || stmt.type === 'Data') return stmt.provider ? [stmt.provider] : [];

    return [];
  });
}

/** A module declares no alias, so one that nothing in it names is a mistake in its call. */
function checkPassedUsed({ address, program }: LoadedModule, call: ModuleBlock): void {
  const used = aliased(choicesIn(program));

  for (const { name, alias, position } of call.providers ?? []) {
    if (alias === undefined || used.has(spellProvider(name, alias))) continue;

    const problem = new ConfigError(`providers gives ${spell(call)} ${spellProvider(name, alias)}, which nothing in it names`, position);
    throw withPlace(problem, position, spell(call), address.caller);
  }
}

/** The providers Clay has, by name. */
export interface ProviderNames {
  has(name: string): boolean;
  names(): Iterable<string>;
}

/** Each call's `providers`, refused where it is written. */
export function checkProviderPasses(loadedModules: LoadedModule[], providers: ProviderNames): void {
  const callOf = callsByModule(loadedModules);

  for (const module of loadedModules) {
    const aliases = new Aliases(module, callOf);

    for (const stmt of module.program) {
      if (stmt.type !== 'Module') continue;

      for (const pass of stmt.providers ?? []) {
        const problem = passProblem(pass, aliases, providers);
        if (problem !== undefined) throw withPlace(problem, problem.position, spell(stmt), module.address);
      }
    }
  }

  for (const module of loadedModules) if (!module.address.isRoot()) checkPassedUsed(module, callOf(module.address));
}

/** The alias of the root instance a block in a module takes, left out for the default one. The provider is asked for only where a call passes one. */
export type RootAlias = (module: ModuleAddress, provider: () => string, alias: string | undefined) => string | undefined;

/** Through each call on the way up: a default instance its call does not pass is the caller's. */
export function rootAliases(loadedModules: LoadedModule[]): RootAlias {
  const callOf = callsByModule(loadedModules);

  const inRoot: RootAlias = (module, provider, alias) => {
    if (module.isRoot()) return alias;

    const pass = callOf(module).providers?.find((passed) => passed.name === provider() && passed.alias === alias);
    if (alias !== undefined && !pass) throw new Error(`${module} names ${spellProvider(provider(), alias)}, which no call passes it, which is a bug`);

    return inRoot(module.caller, provider, pass?.to.alias);
  };

  return inRoot;
}
