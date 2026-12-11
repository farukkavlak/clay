import { getCACertificates } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import { NoReply, Tls, trusted, tryOnce } from '../src';

const TLS: Tls = { ca: trusted(), untrusted: '' };
const GET = { method: 'GET', headers: {} };

describe('the CAs an https request trusts', () => {
  it('are those of the system store too, beside the ones Node brings', () => {
    const system = getCACertificates('system');

    expect(system.length).toBeGreaterThan(0);
    expect(trusted()()).toEqual(expect.arrayContaining([...getCACertificates('default'), ...system]));
  });
});

describe('one try of a request', () => {
  let server: AnsweringServer;

  beforeEach(async () => {
    server = await AnsweringServer.start();
  });

  afterEach(async () => {
    await server.stop();
  });

  it('gives the status, the body and the headers by lowercase name', async () => {
    server.answers('/a', { status: 201, headers: { 'X-Kind': 'note' }, body: 'made' });

    const reply = await tryOnce(new URL(`${server.url}/a`), GET, 5, TLS);

    expect(reply).toMatchObject({ status: 201, body: Buffer.from('made'), headers: { 'x-kind': 'note' } });
  });

  it('gives the body as the server sent it, a byte order mark and a byte that is no UTF-8 kept', async () => {
    const sent = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xff]);
    server.answers('/a', { body: sent });

    expect(await tryOnce(new URL(`${server.url}/a`), GET, 5, TLS)).toMatchObject({ body: sent });
  });

  it('joins a header sent more than once', async () => {
    server.answers('/a', { headers: { 'set-cookie': ['a=1', 'b=2'] } });

    const reply = await tryOnce(new URL(`${server.url}/a`), GET, 5, TLS);

    expect(reply).toMatchObject({ headers: { 'set-cookie': 'a=1, b=2' } });
  });

  it('sends the method, the headers and the body', async () => {
    server.answers('/a', {});

    await tryOnce(new URL(`${server.url}/a`), { method: 'POST', headers: { 'x-kind': 'note' }, body: 'hello' }, 5, TLS);

    expect(server.asked).toMatchObject([{ method: 'POST', path: '/a', headers: { 'x-kind': 'note', 'content-length': '5' }, body: 'hello' }]);
  });

  it('adds the query to the address, beside one it has, and names it in no message', async () => {
    server.answers('/a?v=1&v=2&key=k+1', { cut: true });

    const reply = await tryOnce(new URL(`${server.url}/a?v=1`), { ...GET, query: { v: '2', key: 'k 1' } }, 5, TLS);

    expect(server.asked[0].path).toBe('/a?v=1&v=2&key=k+1');
    expect(reply).toBeInstanceOf(NoReply);
    expect((reply as NoReply).message).not.toContain('key');
  });

  it('is no reply where the server does not answer in time', async () => {
    server.answers('/a', { hang: true });

    const reply = await tryOnce(new URL(`${server.url}/a`), GET, 1, TLS);

    expect(reply).toBeInstanceOf(NoReply);
    expect(reply).toMatchObject({ message: `GET ${server.url}/a got no answer (timed out after 1s)` });
  });

  it('is no reply where the body is cut off', async () => {
    server.answers('/a', { cut: true });

    const reply = await tryOnce(new URL(`${server.url}/a`), GET, 5, TLS);

    expect(reply).toBeInstanceOf(NoReply);
    expect(reply).toMatchObject({ message: expect.stringMatching(`^GET ${server.url}/a answered 200, but the body was cut off`) });
  });

  it('is no reply where nothing listens', async () => {
    const gone = await AnsweringServer.start();
    const url = new URL(`${gone.url}/a`);
    await gone.stop();

    const reply = await tryOnce(url, { ...GET, query: { key: 's3cret' } }, 5, TLS);

    expect(reply).toMatchObject({ name: 'NoReply', message: `GET ${url.href} got no answer (ECONNREFUSED)` });
  });
});
