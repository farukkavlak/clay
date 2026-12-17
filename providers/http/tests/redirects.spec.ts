import { ExactNumber, kit } from '@clay/provider';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import httpProvider from '../src';
import { after, Hop } from '../src/redirects';

const provider = httpProvider(kit, { root: '/' });
const number = (text: string) => ExactNumber.parse(text);
const fixture = (name: string) => readFileSync(path.join(__dirname, '../../../tests/tls', name), 'utf8');

/** What a message with an address a server chose quotes. */
const SENT = ['method', 'url', 'request_headers', 'request_body', 'client_certificate_pem'];
const ADDRESS = { quotes: ['method', 'url'] };

/** The whole reason and the shorter one. */
const reason = (whole: string, shorter: string) => new kit.Refusal(whole, { quotes: SENT, shorter: new kit.Refusal(shorter, ADDRESS) });

const led = (from: string, to: string) => {
  const hop: Hop = { url: new URL(from), request: { method: 'GET', headers: { authorization: 't' } }, tls: { ca: () => [], untrusted: '' }, followed: 0, withheld: [] };
  return after(hop, { status: 301, headers: { location: to } });
};

describe('a redirect the http data source is answered', () => {
  let server: AnsweringServer;
  let other: AnsweringServer;
  const started: AnsweringServer[] = [];

  const start = async (...serving: Parameters<typeof AnsweringServer.start>) => {
    const made = await AnsweringServer.start(...serving);
    started.push(made);
    return made;
  };
  const read = (inputs: Record<string, unknown> = {}) => provider.readDataSource('http', { url: `${server.url}/a`, retry_max: number('0'), ...inputs });
  const redirects = (from: AnsweringServer, at: string, location: string, status = 302) => from.answers(at, { status, headers: { location } });

  beforeEach(async () => {
    server = await start();
    other = await start();
  });

  afterEach(async () => {
    await Promise.all(started.splice(0).map((one) => one.stop()));
  });

  it.each([301, 302, 303, 307, 308])('is followed on a %d, with the headers and the body, on the same server', async (status) => {
    redirects(server, '/a', '/b?page=2', status);
    server.answers('/b?page=2', { body: 'moved' });

    const answer = await read({ request_headers: { 'x-api-key': 'k' }, request_body: 'hi' });

    expect(answer.response_body).toBe('moved');
    expect(server.asked[1]).toMatchObject({ method: 'GET', path: '/b?page=2', headers: { 'x-api-key': 'k' }, body: 'hi' });
  });

  it('is followed with a HEAD too', async () => {
    redirects(server, '/a', '/b');
    server.answers('/b', {});

    await read({ method: 'HEAD' });

    expect(server.asked.map(({ method, path: at }) => `${method} ${at}`)).toEqual(['HEAD /a', 'HEAD /b']);
  });

  it('takes to another server only the headers that hold no secret, and no more of them back', async () => {
    redirects(server, '/a', `${other.url}/b`);
    redirects(other, '/b', `${server.url}/c`);
    server.answers('/c', { body: 'back' });

    const answer = await read({ request_headers: { 'X-Api-Key': 'k', Authorization: 't', Accept: 'text/plain', 'Accept-Language': 'tr', 'User-Agent': 'mine' } });

    expect(answer.response_body).toBe('back');
    for (const { headers } of [other.asked[0], server.asked[1]]) {
      expect(headers).toMatchObject({ accept: 'text/plain', 'accept-language': 'tr', 'user-agent': 'mine' });
      expect(headers).not.toHaveProperty('x-api-key');
      expect(headers).not.toHaveProperty('authorization');
    }
  });

  it('says what another server was not sent where the read fails there', async () => {
    redirects(server, '/a', `${other.url}/b?sig=s3cr3t`);
    other.answers('/b?sig=s3cr3t', { status: 401 });
    const note = 'answered 401; Clay no longer sent all of "request_headers", as the redirect led to another server';

    await expect(read({ request_headers: { authorization: 't' } })).rejects.toThrow(
      reason(`GET ${server.url}/a was redirected, and ${other.url}/b?… ${note}`, `GET ${server.url}/a was redirected, and the address it led to ${note}`)
    );
  });

  it('names no setting for the credentials another server asks for, as Clay would not send them there', async () => {
    redirects(server, '/a', `${other.url}/b`);
    other.answers('/b', { status: 401 });

    await expect(read({})).rejects.toThrow(
      reason(`GET ${server.url}/a was redirected, and ${other.url}/b answered 401`, `GET ${server.url}/a was redirected, and the address it led to answered 401`)
    );
  });

  it('names the setting where a redirect stays on the server', async () => {
    redirects(server, '/a', '/b');
    server.answers('/b', { status: 401 });

    await expect(read({})).rejects.toThrow(`${server.url}/b answered 401; the server asks for credentials, which go in "request_headers"`);
  });

  it.each([404, 401])('says so at the next address too, back on the first server, which answers %i', async (status) => {
    redirects(server, '/a', `${other.url}/b`);
    redirects(other, '/b', `${server.url}/c`);
    server.answers('/c', { status });

    await expect(read({ request_headers: { authorization: 't' } })).rejects.toThrow(
      `${server.url}/c answered ${status}; Clay no longer sent all of "request_headers", as the redirect led to another server`
    );
  });

  it('says nothing was kept back where another server was sent every header', async () => {
    redirects(server, '/a', `${other.url}/b`);

    await expect(read({ request_headers: { accept: 'text/plain' } })).rejects.toThrow(
      reason(`GET ${server.url}/a was redirected, and ${other.url}/b answered 404`, `GET ${server.url}/a was redirected, and the address it led to answered 404`)
    );
  });

  it('shows no query of an address that gives no answer', async () => {
    redirects(server, '/a', 'http://127.0.0.1:1/b?sig=s3cr3t');
    const what = 'got no answer (ECONNREFUSED)';

    await expect(read()).rejects.toThrow(
      reason(`GET ${server.url}/a was redirected, and http://127.0.0.1:1/b?… ${what}`, `GET ${server.url}/a was redirected, and the address it led to ${what}`)
    );
  });

  it('gives each address its own tries', async () => {
    server.answers('/a', { status: 503, afterwards: () => redirects(server, '/a', '/b') });
    server.answers('/b', { status: 503, afterwards: () => server.answers('/b', { body: 'moved' }) });

    const answer = await read({ retry_max: number('1'), retry_wait_min: number('0'), retry_wait_max: number('0') });

    expect(answer.response_body).toBe('moved');
    expect(server.asked.map(({ path: at }) => at)).toEqual(['/a', '/a', '/b', '/b']);
  });

  const countdown = (length: number) => {
    redirects(server, '/a', `/${length - 1}`);
    for (let left = length - 1; left > 0; left -= 1) redirects(server, `/${left}`, `/${left - 1}`);
    server.answers('/0', { body: 'there' });
  };

  it('is followed ten times', async () => {
    countdown(10);

    expect(await read()).toMatchObject({ response_body: 'there' });
  });

  it('fails the read where it is the eleventh', async () => {
    countdown(11);
    const why = 'Clay follows 10 redirects at most';

    await expect(read()).rejects.toThrow(
      reason(
        `GET ${server.url}/a was redirected, and ${server.url}/1 answered 302 to ${server.url}/0; ${why}`,
        `GET ${server.url}/a was redirected, and the address it led to answered 302; ${why}`
      )
    );
    expect(server.asked).toHaveLength(11);
  });

  it('fails a POST, which is sent nowhere else', async () => {
    redirects(server, '/a', '/b?sig=s3cr3t', 307);
    const why = 'Clay follows no redirect of a POST, so "url" must name where the server answers';

    await expect(read({ method: 'POST' })).rejects.toThrow(reason(`POST ${server.url}/a answered 307 to ${server.url}/b?…; ${why}`, `POST ${server.url}/a answered 307; ${why}`));
    expect(server.asked).toHaveLength(1);
  });

  it('fails a read with a body where it points at another server', async () => {
    redirects(server, '/a', `${other.url}/b`);
    const why = 'that is another server, and Clay sends "request_body" only to the one "url" names';

    await expect(read({ request_body: 'hi' })).rejects.toThrow(reason(`GET ${server.url}/a answered 302 to ${other.url}/b; ${why}`, `GET ${server.url}/a answered 302; ${why}`));
    expect(other.asked).toEqual([]);
  });

  it('fails the read where it points nowhere', async () => {
    server.answers('/a', { status: 301 });

    await expect(read()).rejects.toThrow(new kit.Refusal(`GET ${server.url}/a answered 301; it names no web address to go on to`, ADDRESS));
  });

  it('is not what a 304 is', async () => {
    redirects(server, '/a', '/b', 304);

    await expect(read()).rejects.toThrow(new kit.Refusal(`GET ${server.url}/a answered 304`, ADDRESS));
  });

  describe('over TLS', () => {
    const CA = { ca_certificate_pem: fixture('ca.pem') };
    const CLIENT = { client_certificate_pem: fixture('client.pem'), client_key_pem: fixture('client.key') };

    beforeEach(async () => {
      server = await start({ tls: true, askClient: true });
    });

    it('is followed on the same server with the client certificate', async () => {
      redirects(server, '/a', '/b');
      server.answers('/b', { body: 'moved' });

      expect(await read({ ...CA, ...CLIENT })).toMatchObject({ response_body: 'moved' });
    });

    it('is followed to another server with the CAs of ca_certificate_pem', async () => {
      other = await start({ tls: true });
      redirects(server, '/a', `${other.url}/b`);
      other.answers('/b', { body: 'moved' });

      expect(await read({ ...CA, ...CLIENT })).toMatchObject({ response_body: 'moved' });
    });

    it('shows another server no client certificate, and says so where it asks for one', async () => {
      other = await start({ tls: true, askClient: true });
      redirects(server, '/a', `${other.url}/b`);
      other.answers('/b', { body: 'moved' });

      await expect(read({ ...CA, ...CLIENT })).rejects.toThrow(
        /\/b failed the TLS handshake \(ERR_SSL_\w+_ALERT_\w+\); Clay no longer sent "client_certificate_pem", as the redirect led to another server$/
      );
      expect(other.asked).toEqual([]);
    });

    it('fails the read where it points at plain http', async () => {
      redirects(server, '/a', `${other.url}/b`);
      const why = 'Clay follows no redirect from https to http';

      await expect(read({ ...CA, ...CLIENT })).rejects.toThrow(reason(`GET ${server.url}/a answered 302 to ${other.url}/b; ${why}`, `GET ${server.url}/a answered 302; ${why}`));
      expect(other.asked).toEqual([]);
    });
  });
});

// The ports http and https take by default are not a test's to listen on.
describe('the server a redirect leads to', () => {
  it.each([
    ['another path', 'https://example.com/a', 'https://example.com/b'],
    ['https in place of http', 'http://example.com/a', 'https://example.com/a'],
  ])('is the same at %s', (_title, from, to) => {
    expect(led(from, to)).toMatchObject({ request: { headers: { authorization: 't' } }, withheld: [], url: new URL(to) });
  });

  it.each([
    ['a subdomain', 'https://example.com/a', 'https://www.example.com/a'],
    ['another port', 'https://example.com/a', 'https://example.com:8443/a'],
    ['https at another port', 'http://example.com/a', 'https://example.com:8443/a'],
    ['https in place of http at another port', 'http://example.com:8080/a', 'https://example.com/a'],
    ['https at another name', 'http://example.com/a', 'https://example.org/a'],
  ])('is another at %s', (_title, from, to) => {
    const next = led(from, to);

    expect(next).toMatchObject({ withheld: ['all of "request_headers"'], url: new URL(to) });
    expect((next as Hop).request.headers).toEqual({});
  });
});
