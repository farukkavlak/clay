import { BackendBlock, parseModule } from '@clay/parser';
import { kit } from '@clay/provider';
import { backendFrom, StoreBackend } from '@clay/state';

import { stores } from '../src';
import { AzureCredential, AzureLimits, BlobStore } from '../src/BlobStore';

export interface BlobAt {
  account: string;
  container: string;
  key: string;
  endpoint?: string;
  credential: AzureCredential;
}

/** The backend a block on the store gives, as a command builds it, with the credential and the limits a test sets. */
export function azureBackend({ account, container, key, endpoint, credential }: BlobAt, limits?: AzureLimits): StoreBackend {
  const lines = [`storage_account_name = "${account}"`, `container_name = "${container}"`, `key = "${key}"`, ...(endpoint === undefined ? [] : [`endpoint = "${endpoint}"`])];
  const [block] = parseModule([{ file: 'main.clay', content: `clay {\n  backend "azure" "blob" {\n    ${lines.join('\n    ')}\n  }\n}` }]) as BackendBlock[];
  const open = () => new BlobStore({ account, container, endpoint: endpoint === undefined ? undefined : new URL(endpoint), credential }, kit.NoAnswer, limits);
  const blob = { ...stores(kit).blob, open };

  return backendFrom(block, '/project', {}, { package: '@clay/provider-azure', stores: { blob }, guard: (work) => work() }) as StoreBackend;
}
