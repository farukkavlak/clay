import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import type { Provider } from '@clay/provider';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer, Serving } from '../../../tests/answeringServer';
import httpProvider from '../src';

const fixture = (name: string) => readFileSync(path.join(__dirname, '../../../tests/tls', name), 'utf8');

const ONE_TRY = { retry_max: ExactNumber.parse('0') };

const THING = { path: '/things', data: { name: 'a' }, update_method: 'PUT', id: UNKNOWN, response: UNKNOWN };

const CA = { ca_certificate_pem: fixture('ca.pem') };
const CLIENT = { client_certificate_pem: fixture('client.pem'), client_key_pem: fixture('client.key') };

describe('provider "http" TLS settings', () => {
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

  beforeEach(() => {
    provider = httpProvider(kit, { root: '/' });
  });

  afterEach(async () => {
    await server.stop();
  });

  describe('ca_certificate_pem', () => {
    beforeEach(async () => {
      await serve({ tls: true });
    });

    it('is PEM text whose CAs are trusted', async () => {
      await configure(CA);

      await create();

      expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET']);
    });

    it('is named where a server shows a certificate no trusted CA signed', async () => {
      await configure({});

      const refused = create();

      await expect(refused).rejects.toThrow(/failed the TLS handshake \(\w+\); give the CA that signed its certificate in provider "http" "ca_certificate_pem"$/);
      await expect(refused).rejects.toBeInstanceOf(kit.Refusal);
    });

    it('is named where it holds no CA that signed the certificate', async () => {
      await configure({ ca_certificate_pem: fixture('self.pem') });

      await expect(create()).rejects.toThrow('; the CA that signed it is not in provider "http" "ca_certificate_pem"');
      expect(server.asked).toEqual([]);
    });

    it('trusts its CAs for the token request too', async () => {
      server.answers('/token', { body: '{"access_token":"t","token_type":"Bearer"}' }, 'POST');
      await configure({ ...CA, oauth_token_url: `${server.url}/token`, oauth_client_id: 'id', oauth_client_secret: 'secret' });

      await create();

      expect(server.asked.map(({ method, path: at, headers }) => `${method} ${at} ${headers.authorization ?? ''}`)).toEqual([
        'POST /token Basic aWQ6c2VjcmV0',
        'POST /things Bearer t',
        'GET /things/7 Bearer t',
      ]);
    });

    it('is refused as the provider is configured, where it holds no certificate', async () => {
      await expect(configure({ ca_certificate_pem: fixture('server.key') })).rejects.toThrow(
        new kit.Refusal('provider "http" "ca_certificate_pem" holds a PRIVATE KEY block, where only certificates are taken', { quotes: ['ca_certificate_pem'] })
      );
    });
  });

  describe('a client certificate', () => {
    beforeEach(async () => {
      await serve({ tls: true, askClient: true });
    });

    it('is shown to a server that asks for it', async () => {
      await configure({ ...CA, ...CLIENT });

      await create();

      expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET']);
    });

    it('is needed by a server that asks for it', async () => {
      await configure(CA);

      await expect(create()).rejects.toThrow(/failed the TLS handshake \(ERR_SSL_\w+_ALERT_\w+\)$/);
    });

    it('is refused where the key is not the certificate’s', async () => {
      await expect(configure({ ...CLIENT, client_key_pem: fixture('server.key') })).rejects.toThrow(
        new kit.Refusal('provider "http" "client_key_pem" is not the key of the first certificate in provider "http" "client_certificate_pem"', {
          quotes: ['client_certificate_pem'],
        })
      );
    });

    it('is refused where the key is encrypted', async () => {
      const { privateKey } = generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'secret' },
      });

      await expect(configure({ ...CLIENT, client_key_pem: privateKey })).rejects.toThrow(
        new kit.Refusal('provider "http" "client_key_pem" holds an encrypted key; Clay asks for no passphrase, so give the key unencrypted', {
          quotes: ['client_certificate_pem'],
        })
      );
    });
  });

  describe('checks', () => {
    beforeEach(async () => {
      await serve({ tls: true });
    });

    it('marks client_key_pem sensitive, and the certificates not', async () => {
      const schema = await provider.getConfigSchema!();

      expect([schema.ca_certificate_pem.sensitive, schema.client_certificate_pem.sensitive, schema.client_key_pem.sensitive]).toEqual([undefined, undefined, true]);
    });

    it.each(['ca_certificate_pem', 'client_certificate_pem', 'client_key_pem'])('refuses %s set to a file name, and shows no value', async (name) => {
      const refusal = provider.validateConfig!({ url: server.url, ...CLIENT, [name]: 'certs/secret.pem' });

      await expect(refusal).rejects.toThrow(new kit.Refusal(`provider "http" "${name}" holds no PEM text; give the text itself, which file() reads from a file`));
      await expect(refusal).rejects.not.toThrow('secret');
    });

    it.each([
      ['client_certificate_pem', 'client_key_pem'],
      ['client_key_pem', 'client_certificate_pem'],
    ])('refuses %s without %s', async (set, unset) => {
      await expect(provider.validateConfig!({ url: server.url, [set]: CLIENT[set as keyof typeof CLIENT] })).rejects.toThrow(
        `provider "http" "${set}" is set and "${unset}" is not; a client certificate is sent only with its key`
      );
    });

    it('takes a client_key_pem set to null as not set', async () => {
      await expect(provider.validateConfig!({ url: server.url, client_key_pem: null })).resolves.toBeUndefined();
    });

    it('takes a client certificate whose key is not known until apply', async () => {
      await expect(provider.validateConfig!({ url: server.url, client_certificate_pem: CLIENT.client_certificate_pem, client_key_pem: UNKNOWN })).resolves.toBeUndefined();
    });

    it.each([
      ['ca_certificate_pem', CA],
      ['client_certificate_pem', CLIENT],
    ])('refuses %s where no address is https', async (name, settings) => {
      await expect(provider.validateConfig!({ url: 'http://127.0.0.1:1', ...settings })).rejects.toThrow(
        `provider "http" "${name}" is set, and neither "url" nor "oauth_token_url" is https, so it would never be used`
      );
    });

    it('takes ca_certificate_pem where only the token address is https', async () => {
      await expect(
        provider.validateConfig!({
          url: 'http://127.0.0.1:1',
          oauth_token_url: 'https://127.0.0.1:1/token',
          oauth_client_id: 'id',
          oauth_client_secret: 'secret',
          ...CA,
        })
      ).resolves.toBeUndefined();
    });

    it('takes ca_certificate_pem where the address is not known until apply', async () => {
      await expect(provider.validateConfig!({ url: UNKNOWN, ...CA })).resolves.toBeUndefined();
    });

    it('sends no request while a certificate is not known', async () => {
      await configure({ ca_certificate_pem: UNKNOWN });

      await expect(create()).rejects.toThrow('provider "http" sets certificates not known until apply, so rest_object cannot reach its API yet');
      expect(server.asked).toEqual([]);
    });
  });
});

describe('the TLS settings of an http data source', () => {
  const provider = httpProvider(kit, { root: '/' });
  let server: AnsweringServer;

  const serve = async (serving: Serving) => {
    server = await AnsweringServer.start(serving);
    server.answers('/a', { body: 'hello' });
  };
  const read = (inputs: Record<string, unknown>) => provider.readDataSource('http', { url: `${server.url}/a`, ...ONE_TRY, ...inputs });
  const validate = (inputs: Record<string, unknown>) => provider.validateDataSource('http', { url: 'https://127.0.0.1:1', ...inputs });

  describe('as it reads', () => {
    afterEach(async () => {
      await server.stop();
    });

    it('trusts the CAs of ca_certificate_pem', async () => {
      await serve({ tls: true });

      expect(await read(CA)).toMatchObject({ response_body: 'hello' });
    });

    it.each([
      ['where none is given', {}, '; give the CA that signed its certificate in http "ca_certificate_pem"'],
      ['where it holds another CA', { ca_certificate_pem: fixture('self.pem') }, '; the CA that signed it is not in http "ca_certificate_pem"'],
    ])('names ca_certificate_pem %s that signed the certificate', async (_title, settings, hint) => {
      await serve({ tls: true });

      await expect(read(settings)).rejects.toThrow(
        new kit.Refusal(`GET ${server.url}/a failed the TLS handshake (UNABLE_TO_VERIFY_LEAF_SIGNATURE)${hint}`, { quotes: ['method', 'url'] })
      );
    });

    it('shows its client certificate to a server that asks for it', async () => {
      await serve({ tls: true, askClient: true });

      expect(await read({ ...CA, ...CLIENT })).toMatchObject({ response_body: 'hello' });
      await expect(read(CA)).rejects.toThrow(/failed the TLS handshake \(ERR_SSL_\w+_ALERT_\w+\)$/);
    });
  });

  it('marks client_key_pem sensitive, and the certificates not', async () => {
    const schema = await provider.getDataSourceSchema('http');

    expect([schema.ca_certificate_pem.sensitive, schema.client_certificate_pem.sensitive, schema.client_key_pem.sensitive]).toEqual([undefined, undefined, true]);
  });

  it.each([
    ['a file name', { ca_certificate_pem: 'certs/ca.pem' }, 'http "ca_certificate_pem" holds no PEM text; give the text itself, which file() reads from a file', []],
    [
      'a certificate with no key',
      { client_certificate_pem: CLIENT.client_certificate_pem },
      'http "client_certificate_pem" is set and "client_key_pem" is not; a client certificate is sent only with its key',
      [],
    ],
    ['a setting where url is not https', { url: 'http://127.0.0.1:1', ...CA }, 'http "ca_certificate_pem" is set, and "url" is not https, so it would never be used', []],
    [
      'a CA that is a key',
      { ca_certificate_pem: fixture('server.key') },
      'http "ca_certificate_pem" holds a PRIVATE KEY block, where only certificates are taken',
      ['ca_certificate_pem'],
    ],
    [
      'a key of another certificate',
      { ...CLIENT, client_key_pem: fixture('server.key') },
      'http "client_key_pem" is not the key of the first certificate in http "client_certificate_pem"',
      ['client_certificate_pem'],
    ],
  ])('refuses %s before it reads', async (_title, inputs, message, quotes) => {
    await expect(validate(inputs)).rejects.toThrow(new kit.Refusal(message, { quotes }));
  });

  it.each([
    ['a certificate', { ...CLIENT, ca_certificate_pem: UNKNOWN }],
    ['the address', { url: UNKNOWN, ...CA }],
  ])('takes %s not known until apply', async (_title, inputs) => {
    await expect(validate(inputs)).resolves.toBeUndefined();
  });
});
