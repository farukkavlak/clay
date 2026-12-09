import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import type { Provider } from '@clay/provider';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer, Serving } from '../../../tests/answeringServer';
import httpProvider from '../src';

const fixture = (name: string) => readFileSync(path.join(__dirname, '../../../tests/tls', name), 'utf8');

const ONE_TRY = { retry_max: ExactNumber.parse('0') };

const THING = { path: '/things', data: { name: 'a' }, update_method: 'PUT', id: UNKNOWN, response: UNKNOWN };

describe('provider "http" TLS settings', () => {
  let dir: string;
  let server: AnsweringServer;
  let provider: Provider;
  const made: Record<string, unknown>[] = [];

  const serve = async (serving: Serving) => {
    server = await AnsweringServer.start(serving);
    server.answers('/things', { status: 201, body: '{"id":7}' }, 'POST');
    server.answers('/things/7', { body: '{"id":7,"name":"a"}' }, 'GET');
  };
  const configure = (config: Record<string, unknown>) => provider.configure!({ url: server.url, ...ONE_TRY, ...config });
  const create = () => provider.create('rest_object', { config: {}, planned: THING, made: (object) => made.push(object) });
  const inDir = (name: string) => path.join(dir, name);
  const CLIENT = { client_certificate: 'certs/client.pem', client_key: 'certs/client.key' };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-http-tls-'));
    await fs.mkdir(inDir('certs'));
    for (const name of ['ca.pem', 'self.pem', 'client.pem', 'client.key', 'server.key']) await fs.writeFile(inDir(`certs/${name}`), fixture(name), 'utf8');
    provider = httpProvider(kit, { root: dir });
  });

  afterEach(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  describe('ca_certificate', () => {
    beforeEach(async () => {
      await serve({ tls: true });
    });

    it('is a file read from the root module directory, and its CAs are trusted', async () => {
      await configure({ ca_certificate: 'certs/ca.pem' });

      await create();

      expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET']);
    });

    it('is named where a server shows a certificate no trusted CA signed', async () => {
      await configure({});

      await expect(create()).rejects.toThrow(/failed the TLS handshake \(\w+\); name the CA that signed its certificate in provider "http" "ca_certificate"$/);
    });

    it('is named where it holds no CA that signed the certificate', async () => {
      await configure({ ca_certificate: 'certs/self.pem' });

      await expect(create()).rejects.toThrow(`; the CA that signed it is not in provider "http" "ca_certificate" (${inDir('certs/self.pem')})`);
      expect(server.asked).toEqual([]);
    });

    it('trusts its CAs for the token request too', async () => {
      server.answers('/token', { body: '{"access_token":"t","token_type":"Bearer"}' }, 'POST');
      await configure({ ca_certificate: 'certs/ca.pem', oauth_token_url: `${server.url}/token`, oauth_client_id: 'id', oauth_client_secret: 'secret' });

      await create();

      expect(server.asked.map(({ method, path: at, headers }) => `${method} ${at} ${headers.authorization ?? ''}`)).toEqual([
        'POST /token Basic aWQ6c2VjcmV0',
        'POST /things Bearer t',
        'GET /things/7 Bearer t',
      ]);
    });

    it('is refused as the provider is configured, where the file cannot be read', async () => {
      await expect(configure({ ca_certificate: 'certs/gone.pem' })).rejects.toThrow(`provider "http" "ca_certificate" (${inDir('certs/gone.pem')}) cannot be read (ENOENT)`);
    });

    it('is refused where the file holds no certificate', async () => {
      await expect(configure({ ca_certificate: 'certs/server.key' })).rejects.toThrow(
        `provider "http" "ca_certificate" (${inDir('certs/server.key')}) holds a PRIVATE KEY block, where only certificates are taken`
      );
    });
  });

  describe('a client certificate', () => {
    beforeEach(async () => {
      await serve({ tls: true, askClient: true });
    });

    it('is shown to a server that asks for it', async () => {
      await configure({ ca_certificate: 'certs/ca.pem', ...CLIENT });

      await create();

      expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET']);
    });

    it('is needed by a server that asks for it', async () => {
      await configure({ ca_certificate: 'certs/ca.pem' });

      await expect(create()).rejects.toThrow(/failed the TLS handshake \(ERR_SSL_\w+_ALERT_\w+\)$/);
    });

    it('is refused where the key is not the certificate’s', async () => {
      await expect(configure({ ...CLIENT, client_key: 'certs/server.key' })).rejects.toThrow(
        `provider "http" "client_key" (${inDir('certs/server.key')}) is not the key of the first certificate in provider "http" "client_certificate" (${inDir('certs/client.pem')})`
      );
    });

    it('is refused where the key is encrypted', async () => {
      const { privateKey } = generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'secret' },
      });
      await fs.writeFile(inDir('certs/locked.key'), privateKey, 'utf8');

      await expect(configure({ ...CLIENT, client_key: 'certs/locked.key' })).rejects.toThrow(`provider "http" "client_key" (${inDir('certs/locked.key')}) holds an encrypted key`);
    });

    it.each([
      ['client_certificate', 'certs/gone.pem'],
      ['client_key', 'certs/gone.key'],
    ])('is refused where the %s file cannot be read', async (name, file) => {
      await expect(configure({ ...CLIENT, [name]: file })).rejects.toThrow(`provider "http" "${name}" (${inDir(file)}) cannot be read (ENOENT)`);
    });
  });

  describe('checks', () => {
    beforeEach(async () => {
      await serve({ tls: true });
    });

    it.each([
      ['client_certificate', 'client_key'],
      ['client_key', 'client_certificate'],
    ])('refuses %s without %s', async (set, unset) => {
      await expect(provider.validateConfig!({ url: server.url, [set]: 'certs/x' })).rejects.toThrow(
        `provider "http" "${set}" is set and "${unset}" is not; a client certificate is sent only with its key`
      );
    });

    it('takes a client_key set to null as not set', async () => {
      await expect(provider.validateConfig!({ url: server.url, client_key: null })).resolves.toBeUndefined();
    });

    it('takes a client certificate whose key is not known until apply', async () => {
      await expect(provider.validateConfig!({ url: server.url, client_certificate: 'certs/client.pem', client_key: UNKNOWN })).resolves.toBeUndefined();
    });

    it.each([
      ['ca_certificate', { ca_certificate: 'certs/ca.pem' }],
      ['client_certificate', CLIENT],
    ])('refuses %s where no address is https', async (name, settings) => {
      await expect(provider.validateConfig!({ url: 'http://127.0.0.1:1', ...settings })).rejects.toThrow(
        `provider "http" "${name}" is set, and neither "url" nor "oauth_token_url" is https, so it would never be used`
      );
    });

    it('takes ca_certificate where only the token address is https', async () => {
      await expect(
        provider.validateConfig!({
          url: 'http://127.0.0.1:1',
          oauth_token_url: 'https://127.0.0.1:1/token',
          oauth_client_id: 'id',
          oauth_client_secret: 'secret',
          ca_certificate: 'certs/ca.pem',
        })
      ).resolves.toBeUndefined();
    });

    it('takes ca_certificate where the address is not known until apply', async () => {
      await expect(provider.validateConfig!({ url: UNKNOWN, ca_certificate: 'certs/ca.pem' })).resolves.toBeUndefined();
    });

    it('sends no request while a file name is not known', async () => {
      await configure({ ca_certificate: UNKNOWN });

      await expect(create()).rejects.toThrow('provider "http" names certificate files not known until apply, so rest_object cannot reach its API yet');
      expect(server.asked).toEqual([]);
    });
  });
});
