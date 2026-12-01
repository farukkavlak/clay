import { BackendBlock } from '@clay/parser';

import { StateBackend } from '../StateBackend';
import { build, defaultLocal } from './build';
import { blockSettings, Environment } from './settings';
import { PackageStores } from './storeFrom';

/** With no block, the state is the file Clay has always kept next to the configuration. `from` is given where the block names a provider. */
export function backendFrom(block: BackendBlock | undefined, workingDir: string, env: Environment, from?: PackageStores): StateBackend {
  if (block === undefined) return defaultLocal(workingDir);
  if ((block.provider === undefined) !== (from === undefined)) throw new Error('the stores of another backend were loaded, which is a bug');

  return build(blockSettings(block), workingDir, env, from);
}
