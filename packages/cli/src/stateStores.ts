import { closestName, ExpectedError, OutsideError, reasonOf } from '@clay/core';
import { ConfigFiles, rootPackages } from '@clay/orchestrator';
import { BackendBlock, ConfigError, Label } from '@clay/parser';
import { kit, NoAnswer } from '@clay/provider';
import { PackageStores } from '@clay/state';

import { loadPackage, namedIn, packageWithClay, providersWithClay, WantedPackage } from './providerPackages';
import { NeverEnded, unlessStuck } from './unlessStuck';

/** What a store's own code throws may be anything, and a request of one that never ends may have been done. */
async function asked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await unlessStuck(work);
  } catch (error) {
    if (error instanceof NeverEnded) throw new NoAnswer(`the state store gave no answer: ${error.message}`, error);
    if (error instanceof NoAnswer) throw error;

    throw new OutsideError(error);
  }
}

async function storesFrom(cwd: string, wanted: WantedPackage): Promise<PackageStores> {
  const { stores: make } = await loadPackage(cwd, wanted);
  if (typeof make !== 'function') throw wanted.failed('has no function exported as "stores", so it gives no state store');

  let stores: unknown;
  try {
    stores = make(kit);
  } catch (error) {
    // The package's own code runs here.
    throw wanted.failed(`failed to make its state stores: ${reasonOf(error)}`, error);
  }
  return { package: wanted.name, stores, guard: asked };
}

/** The package the configuration lists for the provider, or the one that comes with Clay. */
function packageOf(files: ConfigFiles, { value, position }: Label): WantedPackage {
  if (value === 'local') throw new ConfigError('provider "local" gives no state store; backend "local", with one label, keeps the state in a file', position);

  const listed = rootPackages(files);
  const named = listed.find(({ provider }) => provider.value === value);
  if (named !== undefined) return namedIn(named);

  const name = packageWithClay(value);
  if (name === undefined) {
    const meant = closestName(value, [...listed.map(({ provider }) => provider.value), ...providersWithClay()]);
    const instead = meant === undefined ? '' : `did you mean "${meant}"? Or `;
    throw new ConfigError(`no provider is named "${value}"; ${instead}name its package in clay { providers = { ${value} = "..." } }`, position);
  }

  return { name, failed: (problem, cause) => new ConfigError(`package "${name}" ${problem}`, position, {}, { cause }) };
}

/** The stores of the package the backend block names, where it names one; no other package is loaded. */
export async function storesOfBlock(cwd: string, files: ConfigFiles, block: BackendBlock | undefined): Promise<PackageStores | undefined> {
  return block?.provider === undefined ? undefined : storesFrom(cwd, packageOf(files, block.provider));
}

/** The stores of the package that holds the state `init` took, which the configuration may name no more. */
export async function storesOfRecord(cwd: string, name: string | undefined): Promise<PackageStores | undefined> {
  if (name === undefined) return undefined;

  return storesFrom(cwd, { name, failed: (problem, cause) => new ExpectedError(`package "${name}", whose state store \`clay init\` took before, ${problem}`, { cause }) });
}
