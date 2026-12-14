import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import httpProvider from '../src';

const provider = httpProvider(kit, { root: '/' });
const validate = (inputs: Record<string, unknown>) => provider.validateDataSource('http', { url: 'https://example.com', ...inputs });
const number = (text: string) => ExactNumber.parse(text);
const NO_WAIT = { retry_wait_min: number('0'), retry_wait_max: number('0') };

describe('the http data source', () => {
  let server: AnsweringServer;

  // One try, so a failure is the answer to it; tries again have their own tests.
  const read = (inputs: Record<string, unknown>) => provider.readDataSource('http', { url: `${server.url}/a`, retry_max: number('0'), ...inputs });

  beforeEach(async () => {
    server = await AnsweringServer.start();
  });

  afterEach(async () => {
    await server.stop();
  });

  it('gives the status, the body and the headers of the answer', async () => {
    server.answers('/a', { status: 200, headers: { 'X-Kind': 'note' }, body: 'hello' });

    const answer = await read({});

    expect(answer.status_code).toEqual(ExactNumber.parse('200'));
    expect(answer.response_body).toBe('hello');
    expect(answer.response_headers).toMatchObject({ 'x-kind': 'note' });
  });

  it('reads the body as text, a byte order mark dropped and a byte that is no UTF-8 as U+FFFD', async () => {
    server.answers('/a', { body: Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xff]) });

    const answer = await read({});

    expect(answer.response_body).toBe('a\uFFFD');
  });

  it('sends GET where no method is given', async () => {
    server.answers('/a', {});

    await read({ method: null, request_headers: null, request_body: null });

    expect(server.asked).toMatchObject([{ method: 'GET', path: '/a', body: '' }]);
  });

  it('sends the method, the headers and the body it is given', async () => {
    server.answers('/a', { status: 201 });

    const answer = await read({ method: 'POST', request_headers: { 'content-type': 'text/plain' }, request_body: 'hi' });

    expect(server.asked).toMatchObject([{ method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' }]);
    expect(answer.status_code).toEqual(ExactNumber.parse('201'));
  });

  // Each failure quotes the method and the url alone, so Clay shows it beside a sensitive header.
  it('fails on an answer outside 2xx', async () => {
    await expect(read({})).rejects.toThrow(new kit.Refusal(`GET ${server.url}/a answered 404`, { quotes: ['method', 'url'] }));
  });

  // Where it points is the server's text, which may hold what it was sent.
  it('fails on a redirect, saying where it points, and without it in the shorter reason', async () => {
    server.answers('/a', { status: 301, headers: { location: '/b?sig=s3cr3t' } });
    const follows = '; Clay follows no redirect, so "url" must name where the server answers';

    await expect(read({})).rejects.toThrow(
      new kit.Refusal(`GET ${server.url}/a answered 301 to ${server.url}/b?…${follows}`, {
        quotes: ['method', 'url', 'request_headers', 'request_body', 'client_certificate_pem'],
        shorter: new kit.Refusal(`GET ${server.url}/a answered 301${follows}`, { quotes: ['method', 'url'] }),
      })
    );
  });

  it('fails on a redirect that points nowhere', async () => {
    server.answers('/a', { status: 301 });

    await expect(read({})).rejects.toThrow(
      new kit.Refusal(`GET ${server.url}/a answered 301; Clay follows no redirect, so "url" must name where the server answers`, { quotes: ['method', 'url'] })
    );
  });

  it('fails where the server gives no answer', async () => {
    server.answers('/a', { cut: true });

    await expect(read({})).rejects.toThrow(new kit.Refusal(`GET ${server.url}/a answered 200, but the body was cut off (ECONNRESET)`, { quotes: ['method', 'url'] }));
  });
});

describe('the http data source tried again', () => {
  let server: AnsweringServer;

  const read = (inputs: Record<string, unknown>) => provider.readDataSource('http', { url: `${server.url}/a`, ...NO_WAIT, ...inputs });

  beforeEach(async () => {
    server = await AnsweringServer.start();
  });

  afterEach(async () => {
    await server.stop();
  });

  it('tries a GET again after a 5xx, as many times as retry_max says', async () => {
    server.answers('/a', { status: 503, afterwards: () => server.answers('/a', { body: 'hello' }) });

    const answer = await read({ retry_max: number('1') });

    expect(answer.response_body).toBe('hello');
    expect(server.asked).toHaveLength(2);
  });

  it('tries twice more where retry_max is left out, and names the tries it gave up on', async () => {
    server.answers('/a', { status: 502 });

    await expect(read({})).rejects.toThrow(`GET ${server.url}/a answered 502 after 3 tries`);
    expect(server.asked).toHaveLength(3);
  });

  it('does not try a POST again after a 5xx, since the server may have acted on it', async () => {
    server.answers('/a', { status: 503 });

    await expect(read({ method: 'POST' })).rejects.toThrow(`POST ${server.url}/a answered 503`);
    expect(server.asked).toHaveLength(1);
  });

  it('tries a POST again after a 429, which says the server did nothing', async () => {
    server.answers('/a', { status: 429, afterwards: () => server.answers('/a', { body: 'done' }) });

    const answer = await read({ method: 'POST' });

    expect(answer.response_body).toBe('done');
    expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'POST']);
  });

  it('gives up a try that takes longer than timeout', async () => {
    server.answers('/a', { hang: true });

    await expect(read({ retry_max: number('0'), timeout: number('1') })).rejects.toThrow(`GET ${server.url}/a got no answer (timed out after 1s)`);
  });
});

describe('the http data source checks', () => {
  it.each([
    ['no address', 'nope', 'http "url" is "nope", which is not a URL'],
    ['another scheme', 'ftp://example.com', 'http "url" is "ftp://example.com"; it takes an http or https address'],
    ['a username and password', 'https://ann:pw@example.com', 'http "url" holds credentials, which would be printed wherever the address is'],
    ['a username', 'https://ann@example.com', 'http "url" holds credentials, which would be printed wherever the address is'],
    ['a password', 'https://:pw@example.com', 'http "url" holds credentials, which would be printed wherever the address is'],
  ])('refuses a url with %s', async (_title, url, message) => {
    await expect(validate({ url })).rejects.toThrow(new kit.Refusal(message, { quotes: ['url'] }));
  });

  it('refuses a method it does not send', async () => {
    await expect(validate({ method: 'DELETE' })).rejects.toThrow(new kit.Refusal('http "method" is "DELETE"; it takes GET, HEAD or POST', { quotes: ['method'] }));
  });

  it.each([
    ['name', { 'a b': 'x' }, 'Header name must be a valid HTTP token ["a b"]'],
    ['value', { a: 'x\ny' }, 'Invalid character in header content ["a"]'],
  ])('refuses a header with a bad %s', async (_title, headers, problem) => {
    await expect(validate({ request_headers: headers })).rejects.toThrow(new kit.Refusal(`http "request_headers": ${problem}`, { quotes: ['request_headers'] }));
  });

  it.each([
    ['retry_max', '101', 'http "retry_max" is 101; it takes 0 to 100 tries'],
    ['retry_wait_min', '-1', 'http "retry_wait_min" is -1; it takes 0 to 3600 seconds'],
    ['timeout', '0', 'http "timeout" is 0; it takes 1 to 3600 seconds'],
    ['timeout', '1.5', 'http "timeout" is 1.5, which is not a whole number'],
  ])('refuses %s = %s', async (name, value, message) => {
    await expect(validate({ [name]: number(value) })).rejects.toThrow(new kit.Refusal(message, { quotes: [name] }));
  });

  it('refuses a shortest wait longer than the longest', async () => {
    await expect(validate({ retry_wait_min: number('5'), retry_wait_max: number('2') })).rejects.toThrow(
      new kit.Refusal('http "retry_wait_min" is 5, longer than retry_wait_max, 2', { quotes: ['retry_wait_min', 'retry_wait_max'] })
    );
  });

  it('takes values not known yet', async () => {
    await expect(validate({ url: UNKNOWN, method: UNKNOWN, request_headers: UNKNOWN })).resolves.toBeUndefined();
    await expect(validate({ retry_wait_min: number('31'), retry_wait_max: UNKNOWN })).resolves.toBeUndefined();
    await expect(validate({ request_headers: { a: UNKNOWN } })).resolves.toBeUndefined();
  });
});
