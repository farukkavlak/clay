import type { OpenRequest, ProviderKit, StateStore } from '@clay/provider';

import { ACCOUNT_KEY, AzureCredential, BlobStore, SAS_TOKEN } from './BlobStore';

const ACCOUNT = /^[a-z0-9]{3,24}$/;
const CONTAINER = /^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function accountOf({ values, refuse }: OpenRequest): string {
  const account = values.storage_account_name as string;
  if (!ACCOUNT.test(account)) refuse('storage_account_name', `is "${account}", and an account name is 3 to 24 lowercase letters and digits`);

  return account;
}

function containerOf({ values, refuse }: OpenRequest): string {
  const container = values.container_name as string;
  if (!CONTAINER.test(container)) refuse('container_name', `is "${container}", and a container name is 3 to 63 lowercase letters, digits and single hyphens between them`);

  return container;
}

/** The SDK resolves "." and ".." in the path, which would name another blob, or one in another container. */
function checkKey({ key, refuse }: OpenRequest): void {
  if (key.split('/').some((part) => part === '.' || part === '..')) refuse('key', `is "${key}", which must not hold a "." or ".." part`);
  if (key.endsWith('.')) refuse('key', `is "${key}", which must not end with "."`);
}

/** A SAS token in the endpoint would be printed wherever the address is. */
function endpointOf({ values, refuse }: OpenRequest): URL | undefined {
  if (values.endpoint === undefined) return undefined;

  const url = new URL(values.endpoint as string);
  if (url.search !== '' || url.hash !== '') refuse('endpoint', `holds a query or a fragment; a SAS token is read from ${SAS_TOKEN}`);

  return url;
}

/** An empty variable counts as unset, as `export NAME=` is how a shell often clears one. */
const variable = (env: OpenRequest['env'], name: string) => (env[name] === '' ? undefined : env[name]);

/** The key or the token, from the environment alone: the configuration is checked in. Without either, Entra ID signs in. */
function credentialFrom(env: OpenRequest['env']): AzureCredential {
  const accountKey = variable(env, ACCOUNT_KEY);
  const sasToken = variable(env, SAS_TOKEN);
  if (accountKey !== undefined && sasToken !== undefined) throw new Error(`${ACCOUNT_KEY} and ${SAS_TOKEN} are both set; the Azure state store takes one of them`);
  if (accountKey !== undefined && (!BASE64.test(accountKey) || accountKey.length % 4 !== 0)) throw new Error(`${ACCOUNT_KEY} is not base64, as an account key is`);
  if (accountKey !== undefined) return { accountKey };

  return sasToken === undefined ? { entraId: true } : { sasToken: sasToken.replace(/^\?/, '') };
}

/** The SDK sends an Entra ID token over https alone. */
function checkSignedOver({ refuse }: OpenRequest, endpoint: URL | undefined, credential: AzureCredential): void {
  if (endpoint?.protocol === 'http:' && 'entraId' in credential)
    refuse('endpoint', `is http, and an Entra ID token is sent over https alone; over http, give a key in ${ACCOUNT_KEY} or a token in ${SAS_TOKEN}`);
}

export const blobStore = (kit: ProviderKit): StateStore => ({
  settings: {
    storage_account_name: { type: 'text', required: true },
    container_name: { type: 'text', required: true },
    endpoint: { type: 'url' },
  },
  secrets: { access_key: ACCOUNT_KEY, sas_token: SAS_TOKEN },

  open(request) {
    const account = accountOf(request);
    const container = containerOf(request);
    checkKey(request);
    const endpoint = endpointOf(request);
    const credential = credentialFrom(request.env);
    checkSignedOver(request, endpoint, credential);

    return new BlobStore({ account, container, endpoint, credential }, kit.NoAnswer);
  },
});
