import { ExactNumber, kit, UNKNOWN } from '@clay/provider';
import type { Provider } from '@clay/provider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../tests/answeringServer';
import httpProvider from '../src';

const number = (text: string) => ExactNumber.parse(text);

const planning = (planned: Record<string, unknown>) => ({ path: '/things', data: { name: 'a' }, id_key: ['id'], id: UNKNOWN, response: UNKNOWN, ...planned });

/** What a message with the address of a request quotes, and what one with the server's text may. */
const ADDRESS = { quotes: ['path', 'id', 'update_method', 'id_key'], quotesConfig: ['url'] };
const ALL_SENT = {
  quotes: [...ADDRESS.quotes, 'data'],
  quotesConfig: [
    'url',
    'headers',
    'query',
    'username',
    'password',
    'oauth_token_url',
    'oauth_client_id',
    'oauth_client_secret',
    'oauth_scopes',
    'oauth_params',
    'client_certificate_pem',
  ],
};

describe('rest_object', () => {
  let server: AnsweringServer;
  let provider: Provider;

  let given: Record<string, unknown>[];
  const create = (planned: Record<string, unknown> = {}) => provider.create('rest_object', { config: {}, planned: planning(planned), made: (object) => given.push(object) });
  const prior = { path: '/things', data: { name: 'a' }, update_method: 'PUT', id: '7', response: { id: ExactNumber.parse('7'), name: 'a' } };
  const plan = (proposed: Record<string, unknown>) => provider.plan('rest_object', { prior, proposed: { ...prior, ...proposed }, config: proposed });
  const update = (method = 'PUT') =>
    provider.update('rest_object', {
      prior,
      config: {},
      planned: { ...prior, data: { name: 'b', size: ExactNumber.parse('12345678901234567890.5') }, update_method: method, response: UNKNOWN },
    });
  const importing = (id: string, config: Record<string, unknown>) => provider.importResource!('rest_object', id, { path: '/things', data: { name: 'a' }, ...config });

  beforeEach(async () => {
    given = [];
    server = await AnsweringServer.start();
    provider = httpProvider(kit, { root: '/' });
    // One try, so a failure is the answer to it; tries again have their own tests.
    await provider.configure!({ url: server.url, retry_max: ExactNumber.parse('0') });
  });

  afterEach(async () => {
    await server.stop();
  });

  describe('a request the server answers 401', () => {
    const ASKS = 'The server asks for credentials, which provider "http" gives in "username" and "password", "headers", "query" or the "oauth_" settings.';

    it.each([
      ['no credentials', {}, ASKS],
      ['each set to null', { username: null, oauth_token_url: null, headers: { Authorization: null } }, ASKS],
      ['a header that may be no credentials', { headers: { 'X-Api-Version': '2' } }, ASKS],
      ['a username', { username: 'ann', password: 's3cret' }, 'The server refuses "username" and "password" of provider "http".'],
      ['an Authorization header in any case', { headers: { authorization: 'Bearer s3cret' } }, 'The server refuses the Authorization header in "headers" of provider "http".'],
    ])('says where the credentials go, or which it refuses, given %s', async (_, settings, hint) => {
      await provider.configure!({ url: server.url, retry_max: number('0'), ...settings });
      server.answers('/things', { status: 401, body: '{"message":"Bad credentials"}' }, 'POST');
      const answered = `POST ${server.url}/things answered 401`;

      await expect(create()).rejects.toThrow(
        new kit.Refusal(`${answered}: {"message":"Bad credentials"}\n${hint}`, { ...ALL_SENT, shorter: new kit.Refusal(`${answered}\n${hint}`, ADDRESS) })
      );
    });

    it('says so where the answer is empty too', async () => {
      server.answers('/things/7', { status: 401 }, 'GET');

      await expect(provider.read('rest_object', prior)).rejects.toThrow(new kit.Refusal(`GET ${server.url}/things/7 answered 401\n${ASKS}`, ADDRESS));
    });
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

  it('takes the id from where id_key leads in what the POST answers', async () => {
    server.answers('/things', { body: '{"data":{"id":42}}' }, 'POST');
    server.answers('/things/42', { body: '{}' }, 'GET');

    const object = await create({ id_key: ['data', 'id'] });

    expect(object.id).toBe('42');
    expect(server.asked[1]).toMatchObject({ method: 'GET', path: '/things/42' });
  });

  it.each([
    ['no key the first step names', '{"id":7}'],
    ['a value that is no object on the way', '{"data":7}'],
    ['an empty id at the end of the way', '{"data":{"id":""}}'],
  ])('fails where id_key finds %s, and gives no object', async (_title, body) => {
    server.answers('/things', { body }, 'POST');

    await expect(create({ id_key: ['data', 'id'] })).rejects.toThrow(
      `POST ${server.url}/things answered no "data"."id" that is a number or a string other than "", "." and "..", so Clay cannot find what it may have made there`
    );
    expect(given).toEqual([]);
  });

  it('puts the data at the id it is given, then reads the object there', async () => {
    server.answers('/things/a%2Fb', { status: 201 }, 'PUT');
    server.answers('/things/a%2Fb', { body: '{"name":"a"}' }, 'GET');

    const object = await create({ id: 'a/b' });

    expect(server.asked).toMatchObject([
      { method: 'PUT', path: '/things/a%2Fb', headers: { 'content-type': 'application/json' }, body: '{"name":"a"}' },
      { method: 'GET', path: '/things/a%2Fb' },
    ]);
    expect(object).toMatchObject({ id: 'a/b', response: { name: 'a' } });
    expect(given).toMatchObject([{ id: 'a/b' }]);
  });

  it('fails a PUT at a given id the server refuses, and gives no object', async () => {
    server.answers('/things/a', { status: 409, body: 'taken' }, 'PUT');

    await expect(create({ id: 'a' })).rejects.toThrow(`PUT ${server.url}/things/a answered 409: taken`);
    expect(given).toEqual([]);
  });

  it('keeps an object put at its id where it is gone after the PUT, so the next plan replaces it', async () => {
    server.answers('/things/a', { status: 201 }, 'PUT');

    await expect(create({ id: 'a' })).rejects.toThrow(`PUT ${server.url}/things/a made it, but GET answered 404 for it`);
    expect(given).toMatchObject([{ id: 'a' }]);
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
  ])('fails where a POST answers %s, and gives no object', async (_title, body) => {
    server.answers('/things', { body }, 'POST');

    await expect(create()).rejects.toThrow(
      `POST ${server.url}/things answered no "id" that is a number or a string other than "", "." and "..", so Clay cannot find what it may have made there`
    );
    expect(given).toEqual([]);
  });

  it('fails with the reason the server gives for a refusal', async () => {
    server.answers('/things', { status: 422, body: '{"error":"name is taken"}' }, 'POST');

    const answered = `POST ${server.url}/things answered 422`;
    await expect(create()).rejects.toThrow(new kit.Refusal(`${answered}: {"error":"name is taken"}`, { ...ALL_SENT, shorter: new kit.Refusal(answered, ADDRESS) }));
  });

  it('quotes only the address where the server gives no reason', async () => {
    server.answers('/things', { status: 503 }, 'POST');

    await expect(create()).rejects.toThrow(new kit.Refusal(`POST ${server.url}/things answered 503`, ADDRESS));
  });

  it.each([
    ['no JSON', 'oops', 'answered no JSON', `Unexpected token 'o', "oops" is not valid JSON`],
    ['a number out of reach', '{"id":1e2000}', 'answered a number Clay cannot hold', '"1e2000" is out of range: a number reaches at most 1000 places either side of the point'],
  ])('gives a reason without the text of the server where it answers %s', async (_title, body, said, text) => {
    server.answers('/things', { body }, 'POST');

    const answered = `POST ${server.url}/things ${said}`;
    await expect(create()).rejects.toThrow(new kit.Refusal(`${answered}: ${text}`, { ...ALL_SENT, shorter: new kit.Refusal(answered, ADDRESS) }));
  });

  it('quotes only the address where the server gives no answer', async () => {
    await provider.configure!({ url: 'http://127.0.0.1:1', retry_max: number('0') });

    await expect(create()).rejects.toThrow(new kit.Refusal('POST http://127.0.0.1:1/things got no answer (ECONNREFUSED)', ADDRESS));
  });

  it('reads JSON after a byte order mark', async () => {
    server.answers('/things', { body: Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('{"id":7}')]) }, 'POST');
    server.answers('/things/7', { body: '{"id":7}' }, 'GET');

    expect(await create()).toMatchObject({ id: '7' });
  });

  it('cuts a long reason short', async () => {
    server.answers('/things', { status: 500, body: 'x'.repeat(300) }, 'POST');

    await expect(create()).rejects.toThrow(new RegExp(`answered 500: x{200}…$`));
  });

  it.each([
    ['no JSON', 'oops', 'answered no JSON: '],
    ['JSON that is not UTF-8', Buffer.concat([Buffer.from('{"id":"'), Buffer.from([0xff]), Buffer.from('"}')]), 'answered a body that is not UTF-8, which JSON must be'],
    ['a JSON array', '[1]', 'answered an array, where Clay takes a JSON object'],
    ['a JSON null', 'null', 'answered null, where Clay takes a JSON object'],
    ['JSON nested too deep', `${'{"a":'.repeat(101)}1${'}'.repeat(101)}`, 'answered JSON nested more than 100 levels deep, which Clay cannot hold'],
    ['a number out of reach', '{"id":1e2000}', 'answered a number Clay cannot hold: "1e2000" is out of range'],
  ])('fails where a POST answers %s', async (_title, body, message) => {
    server.answers('/things', { body }, 'POST');

    await expect(create()).rejects.toThrow(`POST ${server.url}/things ${message}`);
  });

  it.each([
    ['answers 404', { status: 404 }, 'POST URL/things made URL/things/7, but GET answered 404 for it'],
    ['fails', { status: 500, body: 'down' }, 'GET URL/things/7 answered 500: down'],
    ['answers no JSON object', { body: '[]' }, 'GET URL/things/7 answered an array, where Clay takes a JSON object'],
    ['gives no answer', { cut: true }, 'URL/things/7'],
  ])('gives the object it made before the read after it %s', async (_title, answer, reason) => {
    server.answers('/things', { body: '{"id":7}' }, 'POST');
    server.answers('/things/7', answer, 'GET');

    await expect(create()).rejects.toThrow(reason.replaceAll('URL', server.url));
    expect(given).toEqual([planning({ id: '7' })]);
  });

  it('reads the object as the server holds it now', async () => {
    server.answers('/things/7', { body: '{"id":7,"name":"b"}' }, 'GET');

    await expect(provider.read('rest_object', prior)).resolves.toEqual({ ...prior, data: { name: 'b' }, response: { id: ExactNumber.parse('7'), name: 'b' } });
  });

  it.each([
    ['takes a changed value', { name: 'a' }, '{"name":"b"}', { name: 'b' }],
    ['leaves out a key the server adds', { name: 'a' }, '{"name":"a","created":"today"}', { name: 'a' }],
    ['keeps a key the server does not give back', { name: 'a', password: 'p' }, '{"name":"a"}', { name: 'a', password: 'p' }],
    ['keeps a key the server gives as null', { password: 'p' }, '{"password":null}', { password: 'p' }],
    ['takes a value for a key set to null', { owner: null }, '{"owner":"b"}', { owner: 'b' }],
    ['goes into an object by its keys', { tags: { a: 'x' } }, '{"tags":{"a":"y","b":"z"}}', { tags: { a: 'y' } }],
    ['takes an array of another length whole', { list: ['a'] }, '{"list":["a","b"]}', { list: ['a', 'b'] }],
    ['goes into each item of an array as long', { list: [{ a: 'x' }, 'b'] }, '{"list":[{"a":"y","id":1},"c"]}', { list: [{ a: 'y' }, 'c'] }],
    ['reads a number as the same value however it is written', { size: ExactNumber.parse('3') }, '{"size":3.0}', { size: ExactNumber.parse('3') }],
    ['takes a value of another kind', { tags: { a: 'x' } }, '{"tags":"none"}', { tags: 'none' }],
    ['takes the whole object where data is null, as an import not known until apply gives', null, '{"name":"a"}', { name: 'a' }],
  ])('compares data with the object the server holds: %s', async (_title, data, body, read) => {
    server.answers('/things/7', { body }, 'GET');

    await expect(provider.read('rest_object', { ...prior, data })).resolves.toHaveProperty('data', read);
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

  it('replaces the object where its path changes', async () => {
    await expect(plan({ path: '/others' })).resolves.toMatchObject({ replace: [['path']] });
  });

  it('replaces the object where the id it is given changes, as it then has another address', async () => {
    await expect(plan({ id: '8' })).resolves.toMatchObject({ replace: [['id']] });
  });

  it('plans new data as an update that keeps the id and reads the object again', async () => {
    await expect(plan({ data: { name: 'b' } })).resolves.toEqual({ after: { ...prior, data: { name: 'b' }, response: UNKNOWN }, replace: [] });
  });

  describe('an update', () => {
    it('puts the data as JSON at the object, then reads it again', async () => {
      server.answers('/things/7', { body: '{}' }, 'PUT');
      server.answers('/things/7', { body: '{"id":7,"name":"b"}' }, 'GET');

      const updated = await update();

      expect(updated).toEqual({ ...prior, data: { name: 'b', size: ExactNumber.parse('12345678901234567890.5') }, response: { id: ExactNumber.parse('7'), name: 'b' } });
      expect(server.asked).toMatchObject([
        { method: 'PUT', path: '/things/7', body: '{"name":"b","size":12345678901234567890.5}', headers: { 'content-type': 'application/json' } },
        { method: 'GET', path: '/things/7' },
      ]);
    });

    it('fails with the reason the server gives for a refusal', async () => {
      server.answers('/things/7', { status: 422, body: 'name is taken' }, 'PUT');

      await expect(update()).rejects.toThrow(`PUT ${server.url}/things/7 answered 422: name is taken`);
    });

    it('sends the whole data in a PATCH where update_method says so', async () => {
      server.answers('/things/7', { status: 204 }, 'PATCH');
      server.answers('/things/7', { body: '{}' }, 'GET');

      await update('PATCH');

      expect(server.asked).toMatchObject([{ method: 'PATCH', path: '/things/7', body: '{"name":"b","size":12345678901234567890.5}' }, { method: 'GET' }]);
    });

    it('tries a PATCH again after a 5xx, as one sent twice leaves what one leaves', async () => {
      await provider.configure!({ url: server.url, retry_max: number('1'), retry_wait_min: number('0'), retry_wait_max: number('0') });
      server.answers('/things/7', { status: 503, afterwards: () => server.answers('/things/7', { status: 204 }, 'PATCH') }, 'PATCH');
      server.answers('/things/7', { body: '{}' }, 'GET');

      await update('PATCH');

      expect(server.asked.map(({ method }) => method)).toEqual(['PATCH', 'PATCH', 'GET']);
    });

    it('fails where the object is gone after the PUT', async () => {
      server.answers('/things/7', { status: 204 }, 'PUT');

      await expect(update()).rejects.toThrow(`PUT ${server.url}/things/7 changed it, but GET answered 404 for it`);
    });
  });

  describe('an import', () => {
    it('takes update_method from the block', async () => {
      await expect(importing('7', { update_method: 'PATCH' })).resolves.toMatchObject({ update_method: 'PATCH' });
    });

    it('takes id_key from the block, and its default where the block leaves it out', async () => {
      await expect(importing('7', { id_key: ['data', 'id'] })).resolves.toMatchObject({ id_key: ['data', 'id'] });
      await expect(importing('7', {})).resolves.toMatchObject({ id_key: ['id'] });
    });

    it('lists rest_object as importable', () => {
      expect(provider.importable).toEqual(['rest_object']);
    });

    it('finds the object by the id and the path of the block, and reads it as a refresh does', async () => {
      server.answers('/things/7', { body: '{"id":7,"name":"b","created":"today"}' }, 'GET');

      const given = await importing('7', {});

      expect(given).toEqual({ path: '/things', id: '7', data: { name: 'a' }, update_method: 'PUT', id_key: ['id'] });
      if (given === null) throw new Error('the import found nothing');
      await expect(provider.read('rest_object', given)).resolves.toEqual({
        path: '/things',
        id: '7',
        data: { name: 'b' },
        update_method: 'PUT',
        id_key: ['id'],
        response: { id: ExactNumber.parse('7'), name: 'b', created: 'today' },
      });
    });

    it.each([
      ['the whole data', UNKNOWN, null],
      ['a value in it', { name: UNKNOWN, list: [UNKNOWN] }, { name: null, list: [null] }],
    ])('gives the server value where %s is not known until apply', async (_title, data, given) => {
      await expect(importing('7', { data })).resolves.toHaveProperty('data', given);
    });

    it('fails where the path is not known until apply', async () => {
      await expect(importing('7', { path: UNKNOWN })).rejects.toThrow('rest_object "path" is not known until apply, so Clay cannot find the object to import yet');
    });

    it('refuses an id other than the one its block gives, which the next plan would replace', async () => {
      await expect(importing('7', { id: '8' })).rejects.toThrow(
        new kit.Refusal('rest_object cannot import the id "7", as its block gives the id "8"; the next plan would delete the object and make another', { quotes: ['id'] })
      );
    });

    it('takes the id its block gives, and one the block does not know yet', async () => {
      await expect(importing('7', { id: '7' })).resolves.toMatchObject({ id: '7' });
      await expect(importing('7', { id: UNKNOWN })).resolves.toMatchObject({ id: '7' });
    });

    it.each(['.', '..'])('refuses the id %s', async (id) => {
      await expect(importing(id, {})).rejects.toThrow(new kit.Refusal(`rest_object cannot import the id "${id}", which names no single object in /things`, { quotes: ['path'] }));
    });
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
    ['no address', 'nope', 'provider "http" "url" is "nope", which is not a URL'],
    ['another scheme', 'ftp://example.com', 'provider "http" "url" is "ftp://example.com"; it takes an http or https address'],
    ['credentials', 'https://ann:pw@example.com', 'provider "http" "url" holds credentials, which would be printed wherever the address is'],
    ['a query', 'https://example.com/?a=1', 'provider "http" "url" is "https://example.com/?a=1"; it takes an address with no "?", and a query in "query"'],
    ['a fragment', 'https://example.com/#a', 'provider "http" "url" is "https://example.com/#a"; it takes an address with no "#"'],
  ])('refuses a url with %s', async (_title, url, message) => {
    await expect(httpProvider(kit, { root: '/' }).configure!({ url })).rejects.toThrow(new kit.Refusal(message, { quotes: ['url'] }));
  });
});

describe('rest_object checks', () => {
  const provider = httpProvider(kit, { root: '/' });
  const validate = (inputs: Record<string, unknown>) => provider.validate('rest_object', { path: '/things', data: {}, ...inputs });

  it.each(['things', '/', '/things/', '/a//b', '/a/./b', '/a/../b', '/..', '/things?a=1', '/things#a'])('refuses the path %s', async (path) => {
    const message = `rest_object "path" is ${JSON.stringify(path)}; it takes a path such as "/things", which starts with "/" and has no empty, "." or ".." part and no "?" or "#"`;

    await expect(validate({ path })).rejects.toThrow(new kit.Refusal(message, { quotes: ['path'] }));
  });

  it.each([
    ['a string', 'a'],
    ['an array', ['a']],
    ['a number', ExactNumber.parse('3')],
    ['a boolean', true],
  ])('refuses data that is %s', async (kind, data) => {
    await expect(validate({ data })).rejects.toThrow(new kit.Refusal(`rest_object "data" is ${kind}; it takes an object, sent as JSON`));
  });

  it.each(['POST', 'put', 'DELETE'])('refuses the update_method %s', async (method) => {
    await expect(validate({ update_method: method })).rejects.toThrow(
      new kit.Refusal(`rest_object "update_method" is "${method}"; it takes PUT or PATCH`, { quotes: ['update_method'] })
    );
  });

  it.each(['', '.', '..'])('refuses the id %j, which names no single object', async (id) => {
    await expect(validate({ id })).rejects.toThrow(new kit.Refusal(`rest_object "id" is ${JSON.stringify(id)}; it takes a string other than "", "." and ".."`, { quotes: ['id'] }));
  });

  it('refuses an id_key with no key, which leads nowhere', async () => {
    await expect(validate({ id_key: [] })).rejects.toThrow(
      new kit.Refusal('rest_object "id_key" is an empty list; it takes the keys that lead to the id in what a POST answers, as ["data", "id"]')
    );
  });

  it('refuses an id_key that holds null, which names no key', async () => {
    await expect(validate({ id_key: ['data', null] })).rejects.toThrow(new kit.Refusal('rest_object "id_key" holds null; each step to the id is a key'));
  });

  it('takes values not known yet', async () => {
    await expect(validate({ id_key: ['data', UNKNOWN] })).resolves.toBeUndefined();
    await expect(validate({ id_key: UNKNOWN })).resolves.toBeUndefined();
    await expect(validate({ path: UNKNOWN, data: UNKNOWN })).resolves.toBeUndefined();
    await expect(validate({ data: { name: UNKNOWN } })).resolves.toBeUndefined();
  });
});

describe('rest_object requests tried again', () => {
  let server: AnsweringServer;
  let provider: Provider;
  const NO_WAIT = { retry_wait_min: number('0'), retry_wait_max: number('0') };

  const configure = (settings: Record<string, unknown> = {}) => provider.configure!({ url: server.url, ...NO_WAIT, ...settings });
  const create = () => provider.create('rest_object', { config: {}, planned: planning({}), made: () => {} });
  const destroy = () => provider.delete('rest_object', { path: '/things', data: {}, id: '7', response: {} });

  beforeEach(async () => {
    server = await AnsweringServer.start();
    provider = httpProvider(kit, { root: '/' });
  });

  afterEach(async () => {
    await server.stop();
  });

  it('tries a GET again after a 5xx, as many times as retry_max says', async () => {
    await configure({ retry_max: number('1') });
    server.answers('/things', { body: '{"id":7}' }, 'POST');
    server.answers('/things/7', { status: 503, afterwards: () => server.answers('/things/7', { body: '{"id":7}' }, 'GET') }, 'GET');

    const object = await create();

    expect(object.response).toEqual({ id: ExactNumber.parse('7') });
    expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET', 'GET']);
  });

  it('names the tries of a request it gave up on', async () => {
    await configure({ retry_max: number('2') });
    server.answers('/things/7', { status: 502, body: 'down' }, 'DELETE');

    await expect(destroy()).rejects.toThrow(`DELETE ${server.url}/things/7 answered 502 after 3 tries: down`);
  });

  it('names the tries of a request that got no answer', async () => {
    await configure({ retry_max: number('1') });
    server.answers('/things/7', { cut: true }, 'DELETE');

    await expect(destroy()).rejects.toThrow(/but the body was cut off \(\w+\) after 2 tries$/);
  });

  it.each([
    ['a 5xx', { status: 503 }, 'answered 503'],
    ['no answer', { cut: true }, 'answered 200, but the body was cut off'],
  ])('does not try a POST again after %s, since the server may have made the object', async (_title, answer, said) => {
    await configure();
    server.answers('/things', answer, 'POST');

    await expect(create()).rejects.toThrow(said);
    expect(server.asked).toHaveLength(1);
  });

  it('tries a POST again after a 429, which says the server made nothing', async () => {
    await configure();
    server.answers('/things', { status: 429, afterwards: () => server.answers('/things', { body: '{"id":7}' }, 'POST') }, 'POST');
    server.answers('/things/7', { body: '{}' }, 'GET');

    await create();

    expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'POST', 'GET']);
  });

  it('gives up a try that takes longer than timeout', async () => {
    await configure({ retry_max: number('0'), timeout: number('1') });
    server.answers('/things/7', { hang: true }, 'DELETE');

    await expect(destroy()).rejects.toThrow(`DELETE ${server.url}/things/7 got no answer (timed out after 1s)`);
  });
});

describe('provider "http" retry settings', () => {
  const provider = httpProvider(kit, { root: '/' });

  it.each([
    ['retry_max', '101', 'provider "http" "retry_max" is 101; it takes 0 to 100 tries'],
    ['retry_wait_min', '-1', 'provider "http" "retry_wait_min" is -1; it takes 0 to 3600 seconds'],
    ['timeout', '0', 'provider "http" "timeout" is 0; it takes 1 to 3600 seconds'],
    ['timeout', '1.5', 'provider "http" "timeout" is 1.5, which is not a whole number'],
  ])('refuses %s = %s', async (name, value, message) => {
    await expect(provider.validateConfig!({ [name]: number(value) })).rejects.toThrow(new kit.Refusal(message, { quotes: [name] }));
  });

  it('refuses a shortest wait longer than the longest, the default one too', async () => {
    await expect(provider.validateConfig!({ retry_wait_min: number('5'), retry_wait_max: number('2') })).rejects.toThrow(
      new kit.Refusal('provider "http" "retry_wait_min" is 5, longer than retry_wait_max, 2', { quotes: ['retry_wait_min', 'retry_wait_max'] })
    );
    await expect(provider.validateConfig!({ retry_wait_min: number('31') })).rejects.toThrow('longer than retry_wait_max, 30');
  });

  it('leaves a wait not known yet to the apply', async () => {
    await expect(provider.validateConfig!({ retry_wait_min: number('31'), retry_wait_max: UNKNOWN })).resolves.toBeUndefined();
  });
});

describe('rest_object credentials', () => {
  let server: AnsweringServer;
  let provider: Provider;

  const configure = (settings: Record<string, unknown>) => provider.configure!({ url: server.url, retry_max: number('0'), ...settings });
  const create = () => provider.create('rest_object', { config: {}, planned: planning({}), made: () => {} });

  beforeEach(async () => {
    server = await AnsweringServer.start();
    provider = httpProvider(kit, { root: '/' });
    server.answers('/things', { body: '{"id":7}' }, 'POST');
    server.answers('/things/7', { body: '{}' }, 'GET');
  });

  afterEach(async () => {
    await server.stop();
  });

  it('sends the headers and basic auth with every request', async () => {
    await configure({ username: 'ann', password: 'pw', headers: { 'X-Api-Key': 'k1' } });

    await create();

    for (const { headers } of server.asked) expect(headers).toMatchObject({ authorization: 'Basic YW5uOnB3', 'x-api-key': 'k1' });
    expect(server.asked).toHaveLength(2);
  });

  it.each([
    ['a password', { username: 'ann', password: UNKNOWN }],
    ['a header', { headers: { 'X-Api-Key': UNKNOWN } }],
    ['the headers', { headers: UNKNOWN }],
    ['the query', { query: UNKNOWN }],
    ['a query value', { query: { api_key: UNKNOWN } }],
  ])('sends nothing while %s is not known until apply', async (_title, settings) => {
    await configure(settings);

    await expect(provider.read('rest_object', { path: '/things', data: {}, id: '7', response: {} })).rejects.toThrow(
      new kit.Refusal('provider "http" sets credentials not known until apply, so rest_object cannot reach its API yet')
    );
    expect(server.asked).toEqual([]);
  });

  it('adds the query to every request, and names it in no message', async () => {
    await configure({ query: { api_key: 's3cret', empty: null } });
    server.answers('/things?api_key=s3cret', { body: '{"id":7}' }, 'POST');
    server.answers('/things/7?api_key=s3cret', { status: 500, body: 'down' }, 'GET');

    const error = await create().catch((error_: unknown) => error_ as Error);

    expect(server.asked.map(({ path }) => path)).toEqual(['/things?api_key=s3cret', '/things/7?api_key=s3cret']);
    expect(error.message).toBe(`GET ${server.url}/things/7 answered 500: down`);
    expect(error.message).not.toContain('s3cret');
  });

  it('leaves out a header set to null', async () => {
    await configure({ headers: { 'X-Api-Key': null } });

    await create();

    expect(server.asked[0].headers).not.toHaveProperty('x-api-key');
  });

  it('sends a username alone with an empty password', async () => {
    await configure({ username: 'ann' });

    await create();

    expect(server.asked[0].headers.authorization).toBe('Basic YW5uOg==');
  });

  it('sends a header the block sets in place of the one Clay would', async () => {
    await configure({ headers: { ACCEPT: 'application/vnd.api+json', Authorization: 'Bearer t' } });

    await create();

    expect(server.asked[0].headers).toMatchObject({ accept: 'application/vnd.api+json', authorization: 'Bearer t', 'content-type': 'application/json' });
  });
});

describe('provider "http" credential settings', () => {
  const provider = httpProvider(kit, { root: '/' });

  it.each([
    ['a password alone', { password: 'pw' }, 'provider "http" "password" is set and "username" is not; basic auth sends a password only with a username', []],
    ['a username with a colon', { username: 'a:b' }, 'provider "http" "username" holds a colon, which basic auth cannot send in a username', []],
    [
      'a username beside an Authorization header',
      { username: 'ann', headers: { authorization: 'Bearer t' } },
      'provider "http" sets "username" and an Authorization header in "headers"; give the credentials one way',
      ['headers'],
    ],
    [
      'a username beside an Authorization header not known yet',
      { username: 'ann', headers: { Authorization: UNKNOWN } },
      'provider "http" sets "username" and an Authorization header in "headers"; give the credentials one way',
      ['headers'],
    ],
    ['a query parameter with no name', { query: { '': 'x' } }, 'provider "http" "query" names a parameter ""; each takes a name', ['query']],
    ['Content-Length', { headers: { 'Content-Length': '3' } }, 'provider "http" "headers" sets Content-Length, which Clay works out from the body it sends', ['headers']],
    ['a header twice', { headers: { 'X-A': '1', 'x-a': '2' } }, 'provider "http" "headers" sets X-A and x-a, which name the same header', ['headers']],
    ['a header name that is no token', { headers: { 'X A': '1' } }, 'provider "http" "headers": Header name must be a valid HTTP token ["X A"]', ['headers']],
  ])('refuses %s', async (_title, config, message, quotes) => {
    await expect(provider.validateConfig!(config)).rejects.toThrow(new kit.Refusal(message, { quotes }));
  });

  it('leaves values not known yet to the apply', async () => {
    await expect(provider.validateConfig!({ username: UNKNOWN, password: 'pw', headers: UNKNOWN })).resolves.toBeUndefined();
  });
});
