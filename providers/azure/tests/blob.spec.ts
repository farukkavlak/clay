import { BackendBlock, ConfigError, parseModule } from '@clay/parser';
import { kit } from '@clay/provider';
import { backendFrom, Environment } from '@clay/state';
import { describe, expect, it } from 'vitest';

import { stores } from '../src';

const azure = (body: string) => parseModule([{ file: 'main.clay', content: `clay {\n  backend "azure" "blob" {\n    ${body}\n  }\n}` }])[0] as BackendBlock;

const built = (block: BackendBlock, env: Environment = {}) =>
  backendFrom(block, '/project', env, { package: '@clay/provider-azure', stores: stores(kit), guard: (work) => work() });

const errorOf = (block: BackendBlock, env: Environment = {}): ConfigError => {
  try {
    built(block, env);
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected the block to be refused');
};

describe('the store of backend "azure" "blob"', () => {
  const PLACE = 'storage_account_name = "acme"\n    container_name = "state"\n    key = "env/state.json"';
  const KEY = Buffer.from('key').toString('base64');

  /** The error a command on the block stops with, where the environment holds what it cannot take. */
  const envErrorOf = (env: Environment): Error => {
    try {
      built(azure(PLACE), env);
    } catch (error) {
      if (error instanceof Error) return error;

      throw error;
    }

    throw new Error('Expected the environment to be refused');
  };

  it('keeps the state at its key in the container of the account', () => {
    const backend = built(azure(PLACE), { AZURE_STORAGE_KEY: KEY });

    expect(backend.choice.type).toBe('blob');
    expect(backend.location).toBe('https://acme.blob.core.windows.net/state/env/state.json');
    expect(backend.choice.settings).toEqual({ storage_account_name: 'acme', container_name: 'state', key: 'env/state.json' });
  });

  it('takes an endpoint, for a server other than Azure', () => {
    const backend = built(azure(`${PLACE}\n    endpoint = "http://127.0.0.1:10000/acme/"`), { AZURE_STORAGE_KEY: KEY });

    expect(backend.location).toBe('http://127.0.0.1:10000/acme/state/env/state.json');
    expect(backend.choice.settings).toMatchObject({ endpoint: 'http://127.0.0.1:10000/acme/' });
  });

  it.each([
    ['an account key', { AZURE_STORAGE_KEY: KEY }],
    ['a SAS token', { AZURE_STORAGE_SAS_TOKEN: 'sv=2024-11-04&sig=c2ln' }],
  ])('takes an http endpoint with %s', (_title, env) => {
    expect(built(azure(`${PLACE}\n    endpoint = "http://127.0.0.1:10000/acme"`), env).location).toBe('http://127.0.0.1:10000/acme/state/env/state.json');
  });

  it('takes an https endpoint with neither, as Entra ID signs in', () => {
    expect(built(azure(`${PLACE}\n    endpoint = "https://blob.local/acme"`)).location).toBe('https://blob.local/acme/state/env/state.json');
  });

  it('refuses an http endpoint with neither, at the endpoint, as an Entra ID token is sent over https alone', () => {
    const error = errorOf(azure(`${PLACE}\n    endpoint = "http://127.0.0.1:10000/acme"`));

    expect(error.message).toBe(
      'endpoint of backend "azure" "blob" is http, and an Entra ID token is sent over https alone; over http, give a key in AZURE_STORAGE_KEY or a token in AZURE_STORAGE_SAS_TOKEN'
    );
    expect(error.position).toMatchObject({ line: 6, column: 16 });
  });

  it.each([
    ['storage_account_name', 'container_name = "state"\n    key = "k"'],
    ['container_name', 'storage_account_name = "acme"\n    key = "k"'],
    ['key', 'storage_account_name = "acme"\n    container_name = "state"'],
  ])('refuses a block with no %s, at its label', (name, body) => {
    const error = errorOf(azure(body));

    expect(error.message).toBe(`backend "azure" "blob" needs "${name}"`);
    expect(error.position).toMatchObject({ line: 2, column: 19 });
  });

  const ACCOUNT = 'an account name is 3 to 24 lowercase letters and digits';
  const CONTAINER = 'a container name is 3 to 63 lowercase letters, digits and single hyphens between them';

  it.each([
    ['an account name with a capital', 'storage_account_name = "Acme"', `storage_account_name of backend "azure" "blob" is "Acme", and ${ACCOUNT}`],
    ['an account name with a hyphen', 'storage_account_name = "ac-me"', `storage_account_name of backend "azure" "blob" is "ac-me", and ${ACCOUNT}`],
    ['an account name too short', 'storage_account_name = "ac"', `storage_account_name of backend "azure" "blob" is "ac", and ${ACCOUNT}`],
    ['an account name too long', `storage_account_name = "${'a'.repeat(25)}"`, `storage_account_name of backend "azure" "blob" is "${'a'.repeat(25)}", and ${ACCOUNT}`],
    ['a container name with a capital', 'container_name = "State"', `container_name of backend "azure" "blob" is "State", and ${CONTAINER}`],
    ['a container name with two hyphens', 'container_name = "st--ate"', `container_name of backend "azure" "blob" is "st--ate", and ${CONTAINER}`],
    ['a container name ending with a hyphen', 'container_name = "state-"', `container_name of backend "azure" "blob" is "state-", and ${CONTAINER}`],
    ['a container name too short', 'container_name = "st"', `container_name of backend "azure" "blob" is "st", and ${CONTAINER}`],
    ['a container name too long', `container_name = "${'s'.repeat(64)}"`, `container_name of backend "azure" "blob" is "${'s'.repeat(64)}", and ${CONTAINER}`],
    ['a key starting with a slash', 'key = "/k"', 'key of backend "azure" "blob" is "/k", which must not start or end with "/"'],
    ['a key ending with a slash', 'key = "k/"', 'key of backend "azure" "blob" is "k/", which must not start or end with "/"'],
    ['a key with an empty part', 'key = "a//k"', 'key of backend "azure" "blob" is "a//k", which must not hold "//"'],
    ['a key with a ".." part', 'key = "a/../k"', 'key of backend "azure" "blob" is "a/../k", which must not hold a "." or ".." part'],
    ['a key that is ".."', 'key = ".."', 'key of backend "azure" "blob" is "..", which must not hold a "." or ".." part'],
    ['a key with a "." part', 'key = "a/./k"', 'key of backend "azure" "blob" is "a/./k", which must not hold a "." or ".." part'],
    ['a key ending with a dot', 'key = "state."', 'key of backend "azure" "blob" is "state.", which must not end with "."'],
    ['a key too long for its lock', `key = "${'k'.repeat(1020)}"`, 'key of backend "azure" "blob" would give its lock a name of 1025 characters, and Azure takes 1024 at most'],
    ['an endpoint that is no URL', 'endpoint = "blob.local"', 'endpoint of backend "azure" "blob" is "blob.local", which is not a URL'],
    [
      'an endpoint with credentials',
      'endpoint = "https://me:secret@blob.local"',
      'endpoint of backend "azure" "blob" holds credentials, which would be printed wherever the address is',
    ],
    [
      'an endpoint with a SAS token',
      'endpoint = "https://blob.local/acme?sig=secret"',
      'endpoint of backend "azure" "blob" holds a query or a fragment; a SAS token is read from AZURE_STORAGE_SAS_TOKEN',
    ],
  ])('refuses %s, at the value', (_title, line, message) => {
    const [name] = line.split(' ');
    const others = PLACE.split('\n    ').filter((setting) => !setting.startsWith(`${name} `));
    const error = errorOf(azure([line, ...others].join('\n    ')));

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 3, column: name.length + 8 });
  });

  it('takes the longest names Azure takes', () => {
    const body = `storage_account_name = "${'a'.repeat(24)}"\n    container_name = "${'s'.repeat(63)}"\n    key = "${'k'.repeat(1019)}"`;

    expect(built(azure(body)).choice.settings).toMatchObject({ storage_account_name: 'a'.repeat(24), container_name: 's'.repeat(63) });
  });

  it.each([
    ['access_key', 'AZURE_STORAGE_KEY'],
    ['sas_token', 'AZURE_STORAGE_SAS_TOKEN'],
  ])('refuses %s in the block, naming where it is read from, at the value', (name, variable) => {
    const error = errorOf(azure(`${PLACE}\n    ${name} = "secret"`));

    expect(error.message).toBe(`${name} of backend "azure" "blob" is read from ${variable}, never from the configuration, which is checked in`);
    expect(error.position).toMatchObject({ line: 6, column: name.length + 8 });
  });

  it('refuses an attribute it does not take, naming those it does', () => {
    const error = errorOf(azure(`${PLACE}\n    use_msi = true`));

    expect(error.message).toBe('backend "azure" "blob" takes only "storage_account_name", "container_name", "endpoint", "key", not "use_msi"');
    expect(error.position).toMatchObject({ line: 6, column: 15 });
  });

  it('refuses both a key and a SAS token in the environment', () => {
    expect(envErrorOf({ AZURE_STORAGE_KEY: KEY, AZURE_STORAGE_SAS_TOKEN: 'sig=x' }).message).toBe(
      'AZURE_STORAGE_KEY and AZURE_STORAGE_SAS_TOKEN are both set; the Azure state store takes one of them'
    );
  });

  it.each([
    ['a character base64 does not have', 'not a key!'],
    ['a length base64 does not have', 'a2V5a'],
  ])('refuses a key with %s, and does not print it', (_title, key) => {
    expect(envErrorOf({ AZURE_STORAGE_KEY: key }).message).toBe('AZURE_STORAGE_KEY is not base64, as an account key is');
  });
});
