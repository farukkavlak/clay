import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import type { Provider } from '@clay/provider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import httpProvider from '../src';

const made = (planned: Record<string, unknown>) => ({ path: '/things', data: { name: 'a' }, id: UNKNOWN, response: UNKNOWN, ...planned });

describe('rest_object', () => {
  let server: AnsweringServer;
  let provider: Provider;

  const create = (planned: Record<string, unknown> = {}) => provider.create('rest_object', { config: {}, planned: made(planned) });
  const prior = { path: '/things', data: { name: 'a' }, id: '7', response: { id: ExactNumber.parse('7'), name: 'a' } };
  const plan = (proposed: Record<string, unknown>) => provider.plan('rest_object', { prior, proposed: { ...prior, ...proposed }, config: proposed });

  beforeEach(async () => {
    server = await AnsweringServer.start();
    provider = httpProvider(kit, { root: '/' });
    await provider.configure!({ url: server.url });
  });

  afterEach(async () => {
    await server.stop();
  });

  it('posts the data as JSON, then reads the object at the id the server gave it', async () => {
    server.answers('/things', { status: 201, body: '{"id":7}' }, 'POST');
    server.answers('/things/7', { body: '{"id":7,"name":"a","size":12345678901234567890.5,"tags":["x"],"owner":null}' }, 'GET');

    const object = await create({ data: { name: 'a', size: ExactNumber.parse('12345678901234567890.5') } });

    expect(server.asked).toMatchObject([
      { method: 'POST', path: '/things', headers: { 'content-type': 'application/json' }, body: '{"name":"a","size":12345678901234567890.5}' },
      { method: 'GET', path: '/things/7' },
    ]);
    expect(object.id).toBe('7');
    expect(object.response).toEqual({ id: ExactNumber.parse('7'), name: 'a', size: ExactNumber.parse('12345678901234567890.5'), tags: ['x'], owner: null });
  });

  it('takes an id that is a string, and puts it in the address as one path segment', async () => {
    server.answers('/things', { body: '{"id":"a/b"}' }, 'POST');
    server.answers('/things/a%2Fb', { body: '{}' }, 'GET');

    const object = await create();

    expect(object.id).toBe('a/b');
    expect(server.asked[1]).toMatchObject({ method: 'GET', path: '/things/a%2Fb' });
  });

  it('joins the path to an address that has a path of its own', async () => {
    await provider.configure!({ url: `${server.url}/v1/` });
    server.answers('/v1/things', { body: '{"id":1}' }, 'POST');
    server.answers('/v1/things/1', { body: '{}' }, 'GET');

    await create();

    expect(server.asked.map(({ path }) => path)).toEqual(['/v1/things', '/v1/things/1']);
  });

  it.each([
    ['no id', '{"name":"a"}'],
    ['an empty id', '{"id":""}'],
    ['an id that is neither a string nor a number', '{"id":true}'],
    ['an id of "."', '{"id":"."}'],
    ['an id of ".."', '{"id":".."}'],
  ])('fails where a POST answers %s', async (_title, body) => {
    server.answers('/things', { body }, 'POST');

    await expect(create()).rejects.toThrow(
      `POST ${server.url}/things answered no "id" that is a number or a string other than "", "." and "..", so Clay cannot find what it may have made there`
    );
  });

  it('fails with the reason the server gives for a refusal', async () => {
    server.answers('/things', { status: 422, body: '{"error":"name is taken"}' }, 'POST');

    await expect(create()).rejects.toThrow(`POST ${server.url}/things answered 422: {"error":"name is taken"}`);
  });

  it('cuts a long reason short', async () => {
    server.answers('/things', { status: 500, body: 'x'.repeat(300) }, 'POST');

    await expect(create()).rejects.toThrow(new RegExp(`answered 500: x{200}…$`));
  });

  it.each([
    ['no JSON', 'oops', 'answered no JSON: '],
    ['a JSON array', '[1]', 'answered an array, where Clay takes a JSON object'],
    ['JSON nested too deep', `${'{"a":'.repeat(101)}1${'}'.repeat(101)}`, 'answered JSON nested more than 100 levels deep, which Clay cannot hold'],
    ['a number out of reach', '{"id":1e2000}', 'answered a number Clay cannot hold: "1e2000" is out of range'],
  ])('fails where a POST answers %s', async (_title, body, message) => {
    server.answers('/things', { body }, 'POST');

    await expect(create()).rejects.toThrow(`POST ${server.url}/things ${message}`);
  });

  it.each([
    ['answers 404', { status: 404 }, 'GET answered 404 for it'],
    ['fails', { status: 500, body: 'down' }, 'reading it failed: GET URL/things/7 answered 500: down'],
    ['answers no JSON object', { body: '[]' }, 'reading it failed: GET URL/things/7 answered an array, where Clay takes a JSON object'],
    ['gives no answer', { cut: true }, 'reading it failed: '],
  ])('says where the object it made is where the read after it %s', async (_title, answer, reason) => {
    server.answers('/things', { body: '{"id":7}' }, 'POST');
    server.answers('/things/7', answer, 'GET');

    await expect(create()).rejects.toThrow(`POST ${server.url}/things made ${server.url}/things/7, but ${reason.replace('URL', server.url)}`);
  });

  it('says to delete by hand the object it made but could not read', async () => {
    server.answers('/things', { body: '{"id":7}' }, 'POST');

    await expect(create()).rejects.toThrow(/, so Clay does not keep it; delete it by hand before you apply again$/);
  });

  it('reads the object as the server holds it now', async () => {
    server.answers('/things/7', { body: '{"id":7,"name":"b"}' }, 'GET');

    await expect(provider.read('rest_object', prior)).resolves.toEqual({ ...prior, response: { id: ExactNumber.parse('7'), name: 'b' } });
  });

  it('reads an object the server answers 404 for as gone', async () => {
    await expect(provider.read('rest_object', prior)).resolves.toBeNull();
  });

  it('fails a read the server answers with another error', async () => {
    server.answers('/things/7', { status: 500 }, 'GET');

    await expect(provider.read('rest_object', prior)).rejects.toThrow(`GET ${server.url}/things/7 answered 500`);
  });

  it('deletes the object at its address', async () => {
    server.answers('/things/7', { status: 204 }, 'DELETE');

    await provider.delete('rest_object', prior);

    expect(server.asked).toMatchObject([{ method: 'DELETE', path: '/things/7' }]);
  });

  it.each([404, 410])('takes %s to a delete as gone already', async (status) => {
    server.answers('/things/7', { status }, 'DELETE');

    await expect(provider.delete('rest_object', prior)).resolves.toBeUndefined();
  });

  it('fails a delete the server refuses', async () => {
    server.answers('/things/7', { status: 409, body: 'in use' }, 'DELETE');

    await expect(provider.delete('rest_object', prior)).rejects.toThrow(`DELETE ${server.url}/things/7 answered 409: in use`);
  });

  it('replaces the object where its path or its data changes', async () => {
    await expect(plan({ path: '/others' })).resolves.toMatchObject({ replace: [['path']] });
    await expect(plan({ data: { name: 'b' } })).resolves.toMatchObject({ replace: [['data']] });
  });
});

describe('rest_object without its address', () => {
  const prior = { path: '/things', data: {}, id: '7', response: {} };

  it('fails where no provider block gives the url', async () => {
    const provider = httpProvider(kit, { root: '/' });
    await provider.configure!({ url: 'https://example.com' });
    await provider.configure!({ url: null });

    await expect(provider.read('rest_object', prior)).rejects.toThrow('rest_object needs the address of its API: set "url" in a provider "http" block');
  });

  it('fails where the url is not known yet', async () => {
    const provider = httpProvider(kit, { root: '/' });
    await provider.configure!({ url: UNKNOWN });

    await expect(provider.read('rest_object', prior)).rejects.toThrow('provider "http" "url" is not known until apply, so rest_object cannot reach its API yet');
  });

  it.each([
    ['no address', 'nope', 'provider "http" "url" is "nope", which is no address'],
    ['another scheme', 'ftp://example.com', 'provider "http" "url" is "ftp://example.com"; it takes an http or https address'],
    ['a query', 'https://example.com/?a=1', 'provider "http" "url" is "https://example.com/?a=1"; it takes an address with no "?" or "#"'],
    ['a fragment', 'https://example.com/#a', 'provider "http" "url" is "https://example.com/#a"; it takes an address with no "?" or "#"'],
  ])('refuses a url with %s', async (_title, url, message) => {
    await expect(httpProvider(kit, { root: '/' }).configure!({ url })).rejects.toThrow(message);
  });
});

describe('rest_object checks', () => {
  const provider = httpProvider(kit, { root: '/' });
  const validate = (inputs: Record<string, unknown>) => provider.validate('rest_object', { path: '/things', data: {}, ...inputs });

  it.each(['things', '/', '/things/', '/a//b', '/a/./b', '/a/../b', '/..', '/things?a=1', '/things#a'])('refuses the path %s', async (path) => {
    await expect(validate({ path })).rejects.toThrow(`rest_object "path" is ${JSON.stringify(path)}; it takes a path such as "/things"`);
  });

  it.each([
    ['a string', 'a'],
    ['an array', ['a']],
    ['a number', ExactNumber.parse('3')],
    ['a boolean', true],
  ])('refuses data that is %s', async (kind, data) => {
    await expect(validate({ data })).rejects.toThrow(`rest_object "data" is ${kind}; it takes an object, sent as JSON`);
  });

  it('takes values not known yet', async () => {
    await expect(validate({ path: UNKNOWN, data: UNKNOWN })).resolves.toBeUndefined();
    await expect(validate({ data: { name: UNKNOWN } })).resolves.toBeUndefined();
  });
});
