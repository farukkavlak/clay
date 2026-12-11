import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import httpProvider from '../src';

const provider = httpProvider(kit, { root: '/' });
const validate = (inputs: Record<string, unknown>) => provider.validateDataSource('http', { url: 'https://example.com', ...inputs });

describe('the http data source', () => {
  let server: AnsweringServer;

  const read = (inputs: Record<string, unknown>) => provider.readDataSource('http', { url: `${server.url}/a`, ...inputs });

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

  it('fails on an answer outside 2xx', async () => {
    await expect(read({})).rejects.toThrow(`GET ${server.url}/a answered 404`);
  });

  it('fails on a redirect, saying where it points', async () => {
    server.answers('/a', { status: 301, headers: { location: '/b' } });

    await expect(read({})).rejects.toThrow(`GET ${server.url}/a answered 301 to /b; Clay follows no redirect, so "url" must name where the server answers`);
  });

  it('fails where the server gives no answer', async () => {
    server.answers('/a', { cut: true });

    await expect(read({})).rejects.toMatchObject({ name: 'NoReply', message: expect.stringContaining('but the body was cut off') });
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

  it('takes values not known yet', async () => {
    await expect(validate({ url: UNKNOWN, method: UNKNOWN, request_headers: UNKNOWN })).resolves.toBeUndefined();
    await expect(validate({ request_headers: { a: UNKNOWN } })).resolves.toBeUndefined();
  });
});
