import { ConfigFiles, Orchestrator, rootPackages } from '@clay/orchestrator';
import { ConfigError, NamedPackage } from '@clay/parser';
import { kit, Provider, ProviderPackage } from '@clay/provider';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { refuseExit } from './exit';
import { reasonOf } from './printable';
import { unlessStuck } from './unlessStuck';

/** A provider's function from its package, not called yet. */
export interface PackagedProvider {
  named: NamedPackage;
  make: ProviderPackage;
}

function failed({ package: { value, position } }: NamedPackage, what: string, error: unknown): ConfigError {
  // Node's list of the files that asked for a module starts with one of Clay's naming.
  const [reason] = reasonOf(error).split('\nRequire stack:');
  return new ConfigError(`package "${value}" ${what}: ${reason}`, position, {}, { cause: error });
}

/** The file Node would load for the package, from the project's directory and not from Clay's own. */
function fileOf(cwd: string, named: NamedPackage): string {
  const { value, position } = named.package;
  const { resolve } = createRequire(path.join(cwd, 'main.clay'));
  try {
    return resolve(value);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (typeof code !== 'string') throw error;

    const installed = resolve.paths(value)?.some((dir) => fs.lstatSync(path.join(dir, value), { throwIfNoEntry: false }) !== undefined);
    if (!installed) throw new ConfigError(`package "${value}" is not installed: run npm install ${value}`, position, {}, { cause: error });
    if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw failed(named, 'has no entry Clay can load, since its exports give none under "default" or "require"', error);
    throw failed(named, 'cannot be loaded', error);
  }
}

/** The default export, which a CommonJS package compiled from TypeScript keeps one level deeper. */
function defaultOf(loaded: unknown): unknown {
  const given = (loaded as { default?: unknown } | null | undefined)?.default;
  return typeof given === 'object' && given !== null && 'default' in given ? given.default : given;
}

async function loadPackage(cwd: string, named: NamedPackage): Promise<PackagedProvider> {
  const { provider, package: pkg } = named;
  if (provider.value === 'local') throw new ConfigError('provider "local" is part of Clay, so it comes from no package', provider.position);

  const url = pathToFileURL(fileOf(cwd, named)).href;
  let make: unknown;
  refuseExit();
  try {
    make = defaultOf(await unlessStuck(() => import(url)));
  } catch (error) {
    // The package's own code runs here, so it may throw anything.
    throw failed(named, 'failed to load', error);
  }

  if (typeof make !== 'function') throw new ConfigError(`package "${pkg.value}" has no function as its default export, so it gives no provider`, pkg.position);
  return { named, make: make as ProviderPackage };
}

/** The packages the root configuration names, in order. */
export async function loadPackages(cwd: string, files: ConfigFiles): Promise<PackagedProvider[]> {
  const packaged: PackagedProvider[] = [];
  for (const named of rootPackages(files)) packaged.push(await loadPackage(cwd, named));

  return packaged;
}

export function registerPackaged(orchestrator: Orchestrator, { named, make }: PackagedProvider): void {
  const create = (): Provider => {
    try {
      return make(kit);
    } catch (error) {
      // The package's own code runs here too.
      throw failed(named, 'failed to make its provider', error);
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
