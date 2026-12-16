import { reasonOf } from '@clay/core';
import { ConfigFiles, Orchestrator, rootPackages } from '@clay/orchestrator';
import { ConfigError, NamedPackage } from '@clay/parser';
import { kit, Provider, ProviderPackage, RunPlace } from '@clay/provider';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { refuseChdir } from './chdir';
import { refuseExit } from './exit';
import { unlessStuck } from './unlessStuck';

/** A provider's function from its package, not called yet. */
export interface PackagedProvider {
  named: NamedPackage;
  make: ProviderPackage;
}

/** A package by its name, and what a problem with it is thrown as. */
export interface WantedPackage {
  name: string;
  failed(problem: string, cause?: unknown): Error;
}

/** What a package gives, each as it was exported. */
export interface LoadedPackage {
  provider: unknown;
  stores: unknown;
}

/** Packages that come with Clay, by the provider they give or the state stores they hold. Loaded only where asked for, each with its SDK. */
const WITH_CLAY = new Map<string, { name: string; load: () => Promise<unknown> }>([
  ['aws', { name: '@clay/provider-aws', load: () => import('@clay/provider-aws') }],
  ['azure', { name: '@clay/provider-azure', load: () => import('@clay/provider-azure') }],
  ['http', { name: '@clay/provider-http', load: () => import('@clay/provider-http') }],
]);

/** The package that comes with Clay for `provider`, where one does. */
export const packageWithClay = (provider: string) => WITH_CLAY.get(provider)?.name;

/** The providers whose packages come with Clay. */
export const providersWithClay = () => WITH_CLAY.keys();

const failedWith = (wanted: WantedPackage, what: string, error: unknown): Error => {
  // Node's list of the files that asked for a module starts with one of Clay's naming.
  const [reason] = reasonOf(error).split('\nRequire stack:');
  return wanted.failed(`${what}: ${reason}`, error);
};

/** A package the configuration names, refused where it is written. */
export const namedIn = ({ package: { value, position } }: NamedPackage): WantedPackage => ({
  name: value,
  failed: (problem, cause) => new ConfigError(`package "${value}" ${problem}`, position, {}, { cause }),
});

/** The file Node would load for the package, from the project's directory and not from Clay's own. */
function fileOf(cwd: string, wanted: WantedPackage): string {
  const { name } = wanted;
  const { resolve } = createRequire(path.join(cwd, 'main.clay'));
  try {
    return resolve(name);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (typeof code !== 'string') throw error;

    const installed = resolve.paths(name)?.some((dir) => fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false }) !== undefined);
    if (!installed) throw wanted.failed(`is not installed: run npm install ${name}`, error);
    if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw failedWith(wanted, 'has no entry Clay can load, since its exports give none under "default" or "require"', error);
    throw failedWith(wanted, 'cannot be loaded', error);
  }
}

const exported = (from: unknown, name: string): unknown => (from as Record<string, unknown> | null | undefined)?.[name];

/** The default export, which a CommonJS package compiled from TypeScript keeps one level deeper. */
function defaultOf(loaded: unknown): unknown {
  const given = exported(loaded, 'default');
  return typeof given === 'object' && given !== null && 'default' in given ? given.default : given;
}

/** Node finds the named exports of a CommonJS package only where it can read them off its code; all are on its default. */
const storesOf = (loaded: unknown) => exported(loaded, 'stores') ?? exported(exported(loaded, 'default'), 'stores');

function importOf(cwd: string, wanted: WantedPackage): () => Promise<unknown> {
  const own = [...WITH_CLAY.values()].find(({ name }) => name === wanted.name);
  if (own !== undefined) return own.load;

  const url = pathToFileURL(fileOf(cwd, wanted)).href;
  return () => import(url);
}

export async function loadPackage(cwd: string, wanted: WantedPackage): Promise<LoadedPackage> {
  const load = importOf(cwd, wanted);
  refuseExit();
  refuseChdir();
  try {
    const loaded = await unlessStuck(load);
    return { provider: defaultOf(loaded), stores: storesOf(loaded) };
  } catch (error) {
    // The package's own code runs here, so it may throw anything.
    throw failedWith(wanted, 'failed to load', error);
  }
}

/** Undefined where the package gives state stores alone. */
async function packagedProvider(cwd: string, named: NamedPackage): Promise<PackagedProvider | undefined> {
  const { provider, package: pkg } = named;
  if (provider.value === 'local') throw new ConfigError('provider "local" is part of Clay, so it comes from no package', provider.position);

  const { provider: make, stores } = await loadPackage(cwd, namedIn(named));
  if (typeof make === 'function') return { named, make: make as ProviderPackage };
  if (typeof stores === 'function') return undefined;

  throw new ConfigError(`package "${pkg.value}" has no function as its default export, so it gives no provider`, pkg.position);
}

/** The providers of the packages the root configuration names, in order. */
export async function loadPackages(cwd: string, files: ConfigFiles): Promise<PackagedProvider[]> {
  const packaged: PackagedProvider[] = [];
  for (const named of rootPackages(files)) {
    const provider = await packagedProvider(cwd, named);
    if (provider) packaged.push(provider);
  }

  return packaged;
}

export function registerPackaged(orchestrator: Orchestrator, { named, make }: PackagedProvider, place: RunPlace): void {
  const create = (): Provider => {
    try {
      return make(kit, place);
    } catch (error) {
      // The package's own code runs here too.
      throw failedWith(namedIn(named), 'failed to make its provider', error);
    }
  };

  try {
    orchestrator.registerProvider(create, named.provider.value);
  } catch (error) {
    if (error instanceof ConfigError) throw error;

    // Reading what a provider is may run its own code, so it may throw anything.
    throw new ConfigError(`package "${named.package.value}": ${reasonOf(error)}`, named.provider.position, {}, { cause: error });
  }
}
