import { trusted } from '@clay/http';
import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import type { Provider } from '@clay/provider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import httpProvider from '../src';
import { Client } from '../src/Client';
import { OAuth, Tokens } from '../src/oauth';

const ONCE = { max: 0, waitMin: 0, waitMax: 0, timeout: 5 };

const PLAIN = { ca: trusted(), untrusted: '' };
const TOKEN = '{"access_token":"t1","token_type":"Bearer","expires_in":3600}';
/** What every message about a token request quotes. */
const TOKEN_URL = { quotesConfig: ['oauth_token_url'] };
const REFUSED = 'The token server refuses "oauth_client_id" and "oauth_client_secret" of provider "http".';
const prior = { path: '/things', data: {}, id: '7', response: {} };

describe('rest_object with OAuth2 client credentials', () => {
  let server: AnsweringServer;
  let provider: Provider;

  const configure = (settings: Record<string, unknown> = {}) =>
    provider.configure!({
      url: server.url,
      retry_max: ExactNumber.parse('0'),
      oauth_token_url: `${server.url}/token`,
      oauth_client_id: 'app',
      oauth_client_secret: 's3cret',
      ...settings,
    });

  beforeEach(async () => {
    server = await AnsweringServer.start();
    provider = httpProvider(kit, { root: '/' });
    server.answers('/token', { body: TOKEN }, 'POST');
    server.answers('/things/7', { body: '{}' }, 'GET');
    server.answers('/things/7', { status: 204 }, 'DELETE');
  });

  afterEach(async () => {
    await server.stop();
  });

  it('asks for a token with the id and secret in a header, once, and sends it with each request', async () => {
    await configure({ oauth_scopes: ['read', 'write'], oauth_params: { audience: 'api' } });

    await provider.read('rest_object', prior);
    await provider.delete('rest_object', prior);

    const [asked, ...requests] = server.asked;
    expect(asked).toMatchObject({ method: 'POST', path: '/token', headers: { authorization: `Basic ${Buffer.from('app:s3cret').toString('base64')}` } });
    expect(Object.fromEntries(new URLSearchParams(asked.body))).toEqual({ audience: 'api', grant_type: 'client_credentials', scope: 'read write' });
    expect(requests.map(({ method, headers }) => `${method} ${headers.authorization}`)).toEqual(['GET Bearer t1', 'DELETE Bearer t1']);
  });

  it('form-encodes the id and secret before they go in the header', async () => {
    await configure({ oauth_client_id: 'my app', oauth_client_secret: 'a:b&c' });

    await provider.read('rest_object', prior);

    expect(server.asked[0].headers.authorization).toBe(`Basic ${Buffer.from('my+app:a%3Ab%26c').toString('base64')}`);
  });

  it('asks for a new token once it is configured again, as the values may differ', async () => {
    await configure();
    await provider.read('rest_object', prior);
    await configure({ oauth_client_secret: 'other' });

    await provider.read('rest_object', prior);

    expect(server.asked.filter(({ path }) => path === '/token').map(({ headers }) => headers.authorization)).toEqual([
      `Basic ${Buffer.from('app:s3cret').toString('base64')}`,
      `Basic ${Buffer.from('app:other').toString('base64')}`,
    ]);
  });

  it('sends the id and secret in the body where the server refuses them in a header', async () => {
    server.answers('/token', { status: 401, afterwards: () => server.answers('/token', { body: TOKEN }, 'POST') }, 'POST');
    await configure();

    await provider.read('rest_object', prior);

    const body = Object.fromEntries(new URLSearchParams(server.asked[1].body));
    expect(body).toEqual({ grant_type: 'client_credentials', client_id: 'app', client_secret: 's3cret' });
    expect(server.asked[1].headers.authorization).toBeUndefined();
    expect(server.asked[2].headers.authorization).toBe('Bearer t1');
  });

  it('says what the token server refused, and never the secret', async () => {
    server.answers('/token', { status: 401, body: '{"error":"invalid_client","error_description":"bad secret s3cret"}' }, 'POST');
    await configure();

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`POST ${server.url}/token answered 401: invalid_client\n${REFUSED}`, TOKEN_URL));
    expect(server.asked.filter(({ path }) => path === '/things/7')).toEqual([]);
  });

  it.each([
    ['400 and the code for it', { status: 400, body: '{"error":"invalid_client"}' }, '400: invalid_client'],
    ['401 and no code', { status: 401 }, '401'],
  ])('names the settings the token server refuses with %s', async (_, answer, shown) => {
    server.answers('/token', answer, 'POST');
    await configure();

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`POST ${server.url}/token answered ${shown}\n${REFUSED}`, TOKEN_URL));
  });

  it('names the settings a token comes from where the API refuses it', async () => {
    server.answers('/things/7', { status: 401 }, 'GET');
    await configure();

    await expect(provider.read('rest_object', prior)).rejects.toThrow(
      `GET ${server.url}/things/7 answered 401\nThe server refuses the token from "oauth_token_url" of provider "http", which "oauth_scopes" and "oauth_params" may change.`
    );
  });

  it.each(['invalid_request', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope'])('names the standard error code %s', async (code) => {
    server.answers('/token', { status: 400, body: JSON.stringify({ error: code }) }, 'POST');
    await configure();

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`POST ${server.url}/token answered 400: ${code}`, TOKEN_URL));
  });

  it('names the token URL without its query, which may hold a key', async () => {
    server.answers('/token?key=k1', { status: 500 }, 'POST');
    await configure({ oauth_token_url: `${server.url}/token?key=k1` });

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`POST ${server.url}/token answered 500`, TOKEN_URL));
  });

  it('names it without its query where the server gives no answer', async () => {
    await configure({ oauth_token_url: 'http://127.0.0.1:1/token?key=k1' });

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal('POST http://127.0.0.1:1/token got no answer (ECONNREFUSED)', TOKEN_URL));
  });

  it('leaves out an error the server words itself, which may hold the secret', async () => {
    server.answers('/token', { status: 400, body: '{"error":"czNjcmV0 is wrong"}' }, 'POST');
    await configure();

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`POST ${server.url}/token answered 400`, TOKEN_URL));
  });

  it.each([
    ['no JSON', 'nope', 'answered no JSON'],
    ['JSON that is not UTF-8', Buffer.concat([Buffer.from('{"access_token":"t'), Buffer.from([0xff]), Buffer.from('"}')]), 'answered a body that is not UTF-8, which JSON must be'],
    ['no token', '{"token_type":"Bearer"}', 'answered no "access_token"'],
    ['another type of token', '{"access_token":"t1","token_type":"mac"}', 'answered a token of another type than bearer, the one Clay sends'],
  ])('refuses a token answer with %s', async (_title, body, said) => {
    server.answers('/token', { body }, 'POST');
    await configure();

    await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`POST ${server.url}/token ${said}`, TOKEN_URL));
  });

  it('sends nothing while a value of it is not known until apply', async () => {
    await configure({ oauth_client_secret: UNKNOWN });

    await expect(provider.read('rest_object', prior)).rejects.toThrow('provider "http" sets credentials not known until apply, so rest_object cannot reach its API yet');
    expect(server.asked).toEqual([]);
  });
});

describe('a token', () => {
  let server: AnsweringServer;
  let now: number;

  beforeEach(async () => {
    server = await AnsweringServer.start();
    now = 0;
  });

  afterEach(async () => {
    await server.stop();
  });

  const oauthAt = () => ({ tokenUrl: new URL(`${server.url}/token`), clientId: 'app', clientSecret: 's', scopes: [], params: {} }) as OAuth;

  it('is asked for once by requests that need it at the same time', async () => {
    server.answers('/token', { body: '{"access_token":"t1"}' });
    const tokens = new Tokens(kit, new Client(), () => now);

    const bearers = await Promise.all([1, 2, 3].map(async () => await tokens.bearer(oauthAt(), ONCE, PLAIN)));

    expect(bearers).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t1']);
    expect(server.asked).toHaveLength(1);
  });

  it('takes an expires_in sent as text', async () => {
    server.answers('/token', { body: '{"access_token":"t1","expires_in":"100"}', afterwards: () => server.answers('/token', { body: '{"access_token":"t2"}' }) });
    const tokens = new Tokens(kit, new Client(), () => now);

    await tokens.bearer(oauthAt(), ONCE, PLAIN);
    now = 70_000;

    expect(await tokens.bearer(oauthAt(), ONCE, PLAIN)).toBe('Bearer t2');
  });

  it('is asked for again a while before it ends, and not before', async () => {
    server.answers('/token', { body: '{"access_token":"t1","expires_in":100}', afterwards: () => server.answers('/token', { body: '{"access_token":"t2"}' }) });
    const oauth: OAuth = { tokenUrl: new URL(`${server.url}/token`), clientId: 'app', clientSecret: 's', scopes: [], params: {} };
    const tokens = new Tokens(kit, new Client(), () => now);

    const first = await tokens.bearer(oauth, ONCE, PLAIN);
    now = 69_000;
    const kept = await tokens.bearer(oauth, ONCE, PLAIN);
    now = 70_000;
    const renewed = await tokens.bearer(oauth, ONCE, PLAIN);

    expect([first, kept, renewed]).toEqual(['Bearer t1', 'Bearer t1', 'Bearer t2']);
  });
});

describe('provider "http" OAuth2 settings', () => {
  const provider = httpProvider(kit, { root: '/' });
  const full = { oauth_token_url: 'https://auth.example.com/token', oauth_client_id: 'app', oauth_client_secret: 's' };

  it.each([
    ['a part of it alone', { oauth_client_id: 'app' }, 'provider "http" sets "oauth_client_id"; OAuth2 also needs "oauth_token_url", "oauth_client_secret"', []],
    ['a username beside it', { ...full, username: 'ann' }, 'provider "http" sets "username" and OAuth2; give the credentials one way', []],
    [
      'an Authorization header beside it',
      { ...full, headers: { authorization: 'x' } },
      'provider "http" sets an Authorization header in "headers" and OAuth2; give the credentials one way',
      ['headers'],
    ],
    ['a parameter Clay sends', { ...full, oauth_params: { scope: 'x' } }, 'provider "http" "oauth_params" sets "scope", which Clay sends itself', []],
    ['a scope with a space', { ...full, oauth_scopes: ['read write'] }, 'provider "http" "oauth_scopes" holds "read write"; a scope is a word with no space', ['oauth_scopes']],
    [
      'a token address with credentials',
      { ...full, oauth_token_url: 'https://a:b@auth.example.com/token' },
      'provider "http" "oauth_token_url" holds credentials, which would be printed wherever the address is',
      ['oauth_token_url'],
    ],
  ])('refuses %s', async (_title, config, message, quotes) => {
    await expect(provider.validateConfig!(config)).rejects.toThrow(new kit.Refusal(message, { quotes }));
  });

  it('checks what is known, and leaves the rest to the apply', async () => {
    await expect(provider.validateConfig!({ ...full, oauth_client_secret: UNKNOWN, oauth_params: UNKNOWN })).resolves.toBeUndefined();
    await expect(provider.validateConfig!({ ...full, oauth_client_secret: UNKNOWN, oauth_scopes: [''] })).rejects.toThrow('a scope is a word with no space');
  });
});
