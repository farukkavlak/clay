import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../../../tests/answeringServer';
import { clay, clayOutput } from '../helpers';

const USE = 'clay {\n  providers = { http = "@clay/provider-http" }\n}\n';

const THING = `resource "rest_object" "thing" {\n  path = "/things"\n  data = { name = "a", size = 3 }\n}\noutput "name" {\n  value = rest_object.thing.response.name\n}\n`;

/** THING with another name, updated with PATCH. */
const patched = (name: string) => THING.replace('"a"', `"${name}"`).replace('size = 3 }', 'size = 3 }\n  update_method = "PATCH"');

/** THING with a password from a sensitive variable in `data`, and no output. */
const secretThing = (name: string) => `resource "rest_object" "thing" {\n  path = "/things"\n  data = { name = "${name}", password = var.secret }\n}\n`;

const failureIn = async (dir: string, ...args: string[]): Promise<{ stdout: string; stderr: string }> => {
  try {
    await promisify(execFile)('node', [clay, ...args], { cwd: dir });
  } catch (error) {
    const { stdout, stderr } = error as { stdout: string; stderr: string };
    return { stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) };
  }

  throw new Error('Expected the command to fail');
};

describe('a rest_object, from the package that comes with Clay', () => {
  let dir: string;
  let server: AnsweringServer;

  const configure = (text: string) => fs.writeFile(path.join(dir, 'main.clay'), `${USE}${text}`);

  const importing = (id: string) => configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}import {\n  to = rest_object.thing\n  id = "${id}"\n}\n`);

  const failure = (...args: string[]) => failureIn(dir, ...args);

  const refusal = async (...args: string[]): Promise<string> => {
    const { stderr } = await failure(...args);
    return stderr;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-rest-object-'));
    server = await AnsweringServer.start();
    server.answers('/things', { status: 201, body: '{"id":7}' }, 'POST');
    server.answers('/things/7', { body: '{"id":7,"name":"a","size":3}' }, 'GET');
    server.answers('/things/7', { status: 204 }, 'DELETE');
  });

  afterEach(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('makes the object, finds it unchanged, and deletes it', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');
    const planned = await clayOutput(dir, 'plan');
    await clayOutput(dir, 'destroy', '--yes');

    expect(applied).toContain('name = "a"');
    expect(planned).toContain('No changes');
    expect(server.asked.map(({ method, path: at }) => `${method} ${at}`)).toEqual(['POST /things', 'GET /things/7', 'GET /things/7', 'GET /things/7', 'DELETE /things/7']);
    expect(server.asked[0].body).toBe('{"name":"a","size":3}');
  });

  it('takes the id from where id_key leads, and finds the object there unchanged', async () => {
    server.answers('/things', { status: 201, body: '{"data":{"id":7}}' }, 'POST');
    const keyed = THING.replace('size = 3 }', 'size = 3 }\n  id_key = ["data", "id"]');
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${keyed}`);
    await clayOutput(dir, 'init');

    await clayOutput(dir, 'apply', '--yes');
    const planned = await clayOutput(dir, 'plan');

    expect(planned).toContain('No changes');
    expect(server.asked.map(({ method, path: at }) => `${method} ${at}`)).toEqual(['POST /things', 'GET /things/7', 'GET /things/7']);
  });

  it('puts the object at the id it is given, finds it there unchanged, and deletes it', async () => {
    server.answers('/things/ann', { status: 201 }, 'PUT');
    server.answers('/things/ann', { body: '{"name":"a","size":3}' }, 'GET');
    server.answers('/things/ann', { status: 204 }, 'DELETE');
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING.replace('size = 3 }', 'size = 3 }\n  id   = "ann"')}`);
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');
    const planned = await clayOutput(dir, 'plan');
    await clayOutput(dir, 'destroy', '--yes');

    expect(applied).toContain('name = "a"');
    expect(planned).toContain('No changes');
    expect(server.asked.map(({ method, path: at }) => `${method} ${at}`)).toEqual([
      'PUT /things/ann',
      'GET /things/ann',
      'GET /things/ann',
      'GET /things/ann',
      'DELETE /things/ann',
    ]);
    expect(server.asked[0].body).toBe('{"name":"a","size":3}');
  });

  it('refuses an object the server reads back that is not UTF-8, so no U+FFFD reaches the state', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    server.answers('/things/7', { body: Buffer.concat([Buffer.from('{"id":7,"name":"'), Buffer.from([0xff]), Buffer.from('","size":3}')]) }, 'GET');

    expect(await refusal('plan')).toContain(`GET ${server.url}/things/7 answered a body that is not UTF-8, which JSON must be`);
  });

  it('sends new data in a PATCH where update_method says so', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${patched('a')}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${patched('b')}`);
    server.answers('/things/7', { status: 204, afterwards: () => server.answers('/things/7', { body: '{"id":7,"name":"b","size":3}' }, 'GET') }, 'PATCH');
    const seen = server.asked.length;

    await clayOutput(dir, 'apply', '--yes');

    expect(server.asked.slice(seen).map(({ method }) => method)).toEqual(['GET', 'PATCH', 'GET']);
  });

  it('puts new data at the object it made, which keeps its id', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING.replace('"a"', '"b"')}`);
    const put = () => server.answers('/things/7', { body: '{"id":7,"name":"b","size":3}' }, 'GET');
    server.answers('/things/7', { body: '{}', afterwards: put }, 'PUT');
    const seen = server.asked.length;

    const planned = await clayOutput(dir, 'plan');
    const applied = await clayOutput(dir, 'apply', '--yes');

    expect(planned).toContain('rest_object.thing will be updated\n      data: {"name":"a","size":3} -> {"name":"b","size":3}');
    expect(applied).toContain('name = "b"');
    expect(server.asked.slice(seen).map(({ method, path: at }) => `${method} ${at}`)).toEqual(['GET /things/7', 'GET /things/7', 'PUT /things/7', 'GET /things/7']);
    expect(server.asked.find(({ method }) => method === 'PUT')?.body).toBe('{"name":"b","size":3}');
  });

  it('puts back a value changed outside Clay', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    server.answers('/things/7', { body: '{"id":7,"name":"x","size":3,"created":"today"}' }, 'GET');
    server.answers('/things/7', { body: '{}' }, 'PUT');

    const planned = await clayOutput(dir, 'plan');
    await clayOutput(dir, 'apply', '--yes');

    expect(planned).toContain('rest_object.thing was changed outside Clay\n      data: {"name":"a","size":3} -> {"name":"x","size":3}');
    expect(planned).toContain('rest_object.thing will be updated\n      data: {"name":"x","size":3} -> {"name":"a","size":3}');
    expect(server.asked.find(({ method }) => method === 'PUT')?.body).toBe('{"name":"a","size":3}');
  });

  it('plans to make it again where the server has lost it', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    server.answers('/things/7', { status: 404 }, 'GET');

    const planned = await clayOutput(dir, 'plan');

    expect(planned).toContain('rest_object.thing will be created');
  });

  it('keeps an object whose read after the create failed, tainted, and replaces it on the next apply', async () => {
    await configure(`provider "http" {\n  url       = "${server.url}"\n  retry_max = 0\n}\n${THING}`);
    await clayOutput(dir, 'init');
    server.answers('/things/7', { status: 500, body: 'down' }, 'GET');

    const refused = await refusal('apply', '--yes');
    server.answers('/things/7', { body: '{"id":7,"name":"a","size":3}' }, 'GET');
    server.answers('/things', { status: 201, body: '{"id":8}' }, 'POST');
    server.answers('/things/8', { body: '{"id":8,"name":"a","size":3}' }, 'GET');
    const planned = await clayOutput(dir, 'plan');
    const seen = server.asked.length;
    await clayOutput(dir, 'apply', '--yes');

    expect(refused).toContain(`GET ${server.url}/things/7 answered 500: down`);
    expect(planned).toContain('tainted, so it is replaced');
    expect(server.asked.slice(seen).map(({ method, path: at }) => `${method} ${at}`)).toEqual(['GET /things/7', 'DELETE /things/7', 'POST /things', 'GET /things/8']);
  });

  it.each([
    ['destroyed where it is deleted first', '', true],
    ['kept where the new one is made first', '\n  lifecycle {\n    create_before_destroy = true\n  }', false],
  ])('says the old object is %s, when the replace fails after the POST', async (_title, lifecycle, destroyed) => {
    const thing = (collection: string) => THING.replace('"/things"', `"${collection}"`).replace('size = 3 }', `size = 3 }${lifecycle}`);
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${thing('/things')}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${thing('/others')}`);
    server.answers('/others', { status: 201, body: '{"id":8}' }, 'POST');
    server.answers('/others/8', { status: 500, body: 'down' }, 'GET');

    const { stdout } = await failure('apply', '--yes');

    expect(stdout.includes('  - rest_object.thing destroyed, to be made again\n')).toBe(destroyed);
  });

  describe('imported', () => {
    it('takes over the object the id names, with no change where it holds the data', async () => {
      server.answers('/things/7', { body: '{"id":7,"name":"a","size":3,"created":"today"}' }, 'GET');
      await importing('7');
      await clayOutput(dir, 'init');

      const planned = await clayOutput(dir, 'plan');
      const applied = await clayOutput(dir, 'apply', '--yes');
      const again = await clayOutput(dir, 'plan');

      expect(planned).toContain('rest_object.thing will be imported from "7"');
      expect(planned).toContain('0 to add, 0 to change, 0 to destroy, 1 to import');
      expect(applied).toContain('name = "a"');
      expect(again).toContain('No changes');
      expect(server.asked.map(({ method }) => method)).not.toContain('PUT');
    });

    it('puts the data where the object holds other values', async () => {
      server.answers('/things/7', { body: '{"id":7,"name":"x","size":3}' }, 'GET');
      server.answers('/things/7', { body: '{}' }, 'PUT');
      await importing('7');
      await clayOutput(dir, 'init');

      const planned = await clayOutput(dir, 'plan');
      await clayOutput(dir, 'apply', '--yes');

      expect(planned).toContain('rest_object.thing will be updated, imported from "7"\n      data: {"name":"x","size":3} -> {"name":"a","size":3}');
      expect(server.asked.find(({ method }) => method === 'PUT')?.body).toBe('{"name":"a","size":3}');
    });

    it('refuses an id the server knows nothing of, with the position of the import', async () => {
      await importing('9');
      await clayOutput(dir, 'init');

      const refused = await refusal('plan');

      expect(refused).toContain('import to rest_object.thing found no rest_object with the id "9"');
      expect(refused).toContain('on main.clay line 14, in import to rest_object.thing:');
    });

    it('refuses an id other than the one the block gives, so no plan deletes what it imported', async () => {
      await configure(
        `provider "http" {\n  url = "${server.url}"\n}\n${THING.replace('size = 3 }', 'size = 3 }\n  id   = "ann"')}import {\n  to = rest_object.thing\n  id = "7"\n}\n`
      );
      await clayOutput(dir, 'init');

      const refused = await refusal('plan');

      expect(refused).toContain('rest_object cannot import the id "7", as its block gives the id "ann"; the next plan would delete the object and make another');
      expect(server.asked.filter(({ method }) => method !== 'GET')).toEqual([]);
    });
  });

  it('refuses a path that leads out of the API, with its position', async () => {
    await configure(`provider "http" {\n  url = "${server.url}/v1"\n}\n${THING.replace('"/things"', '"/../admin"')}`);
    await clayOutput(dir, 'init');

    const refused = await refusal('plan');

    expect(refused).toContain('rest_object "path" is "/../admin"; it takes a path such as "/things"');
    expect(refused).toContain('on main.clay line 7, in resource "rest_object" "thing":');
    expect(server.asked).toEqual([]);
  });

  it.each([['validate'], ['plan']])('refuses in %s a url that is no http address, with its position', async (command) => {
    await configure(`provider "http" {\n  url = "ftp://x"\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const refused = await refusal(command);

    expect(refused).toContain('provider "http" "url" is "ftp://x"; it takes an http or https address');
    expect(refused).toContain('on main.clay line 4, in provider "http":');
  });

  it('refuses in validate a retry setting out of its range, with its position', async () => {
    await configure(`provider "http" {\n  url       = "${server.url}"\n  retry_max = -1\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const refused = await refusal('validate');

    expect(refused).toContain('provider "http" "retry_max" is -1; it takes 0 to 100 tries');
    expect(refused).toContain('on main.clay line 4, in provider "http":');
  });

  it('tries a read again after a 5xx, as the provider block says', async () => {
    server.answers('/things/7', { status: 503, afterwards: () => server.answers('/things/7', { body: '{"id":7,"name":"a","size":3}' }, 'GET') }, 'GET');
    await configure(`provider "http" {\n  url            = "${server.url}"\n  retry_wait_min = 0\n  retry_wait_max = 0\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');

    expect(applied).toContain('name = "a"');
    expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET', 'GET']);
  });

  it('sends basic auth from a sensitive variable with each request', async () => {
    const password = 'variable "password" {\n  default   = "pw"\n  sensitive = true\n}\n';
    await configure(`${password}provider "http" {\n  url      = "${server.url}"\n  username = "ann"\n  password = var.password\n}\n${THING}`);
    await clayOutput(dir, 'init');

    await clayOutput(dir, 'apply', '--yes');

    expect(server.asked.map(({ headers }) => headers.authorization)).toEqual(['Basic YW5uOnB3', 'Basic YW5uOnB3']);
  });

  it('adds the query from a sensitive variable to each request, and prints it nowhere', async () => {
    const key = 'variable "key" {\n  default   = "s3cret"\n  sensitive = true\n}\n';
    server.answers('/things?api_key=s3cret', { status: 201, body: '{"id":7}' }, 'POST');
    server.answers('/things/7?api_key=s3cret', { status: 503 }, 'GET');
    await configure(`${key}provider "http" {\n  url       = "${server.url}"\n  query     = { api_key = var.key }\n  retry_max = 0\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const { stdout, stderr } = await failure('apply', '--yes');

    expect(server.asked.map(({ path: at }) => at)).toEqual(['/things?api_key=s3cret', '/things/7?api_key=s3cret']);
    expect(stderr).toContain(`GET ${server.url}/things/7 answered 503`);
    expect(`${stdout}${stderr}`).not.toContain('s3cret');
  });

  it.each([
    ['the password of its block', '  username  = "ann"\n  password  = var.secret\n', THING],
    ['a part of data', '', secretThing('ann')],
  ])('says what the server answered beside a sensitive value in %s, without the text of the server', async (_title, settings, thing) => {
    // As a server that gives a request back may, which a search for the value itself does not find.
    server.answers('/things', { status: 422, body: `{"got":"${Buffer.from('ann:s3cret').toString('base64')}"}` }, 'POST');
    const secret = 'variable "secret" {\n  default   = "s3cret"\n  sensitive = true\n}\n';
    await configure(`${secret}provider "http" {\n  url       = "${server.url}"\n${settings}}\n${thing}`);
    await clayOutput(dir, 'init');

    const refused = await refusal('apply', '--yes');

    expect(refused).toMatch(new RegExp(`POST ${server.url}/things answered 422$`, 'm'));
    expect(refused).not.toContain('got');
  });

  it('says what the server answered where the address holds a key of data that is not sensitive', async () => {
    const secret = 'variable "secret" {\n  default   = "s3cret"\n  sensitive = true\n}\n';
    server.answers('/filenames', { status: 422 }, 'POST');
    await configure(`${secret}provider "http" {\n  url = "${server.url}"\n}\n${secretThing('ann').replace('"/things"', '"/filenames"')}`);
    await clayOutput(dir, 'init');

    expect(await refusal('apply', '--yes')).toContain(`POST ${server.url}/filenames answered 422`);
  });

  it('prints no sensitive id it is given where a request fails', async () => {
    const secret = 'variable "who" {\n  default   = "s3cret"\n  sensitive = true\n}\n';
    server.answers('/things/s3cret', { status: 409 }, 'PUT');
    await configure(`${secret}provider "http" {\n  url = "${server.url}"\n}\n${THING.replace('size = 3 }', 'size = 3 }\n  id   = var.who')}`);
    await clayOutput(dir, 'init');

    const { stdout, stderr } = await failure('apply', '--yes');

    expect(stdout).toContain('id: (sensitive value)');
    expect(stderr).toContain('rest_object failed to create; a value given to it is sensitive, so the reason is not shown');
    expect(`${stdout}${stderr}`).not.toContain('s3cret');
  });

  it('prints no sensitive path where a request fails', async () => {
    const secret = 'variable "where" {\n  default   = "/s3cret things"\n  sensitive = true\n}\n';
    await configure(`${secret}provider "http" {\n  url = "${server.url}"\n}\n${THING.replace('"/things"', 'var.where')}`);
    await clayOutput(dir, 'init');

    const refused = await refusal('apply', '--yes');

    expect(refused).toContain('rest_object failed to create; a value given to it is sensitive, so the reason is not shown');
    expect(refused).not.toContain('s3cret');
  });

  it('says why the token server refused the credentials', async () => {
    server.answers('/token', { status: 401, body: '{"error":"invalid_client"}' }, 'POST');
    await configure(
      `provider "http" {\n  url                 = "${server.url}"\n  oauth_token_url     = "${server.url}/token"\n  oauth_client_id     = "app"\n  oauth_client_secret = "s3cret"\n}\n${THING}`
    );
    await clayOutput(dir, 'init');

    expect(await refusal('apply', '--yes')).toContain(`POST ${server.url}/token answered 401: invalid_client`);
  });

  it('prints no sensitive part of data the server gives back in its answer', async () => {
    const secret = 'variable "secret" {\n  default   = "s3cret"\n  sensitive = true\n}\n';
    const block = `${secret}provider "http" {\n  url = "${server.url}"\n}\n`;
    server.answers('/things/7', { body: '{"id":7,"name":"a","password":"s3cret"}' }, 'GET');
    await configure(`${block}${secretThing('a')}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');

    const held = await clayOutput(dir, 'state', 'show', 'rest_object.thing');
    await configure(`${block}${secretThing('b')}`);
    const planned = await clayOutput(dir, 'plan');
    await configure(`${block}${secretThing('a')}output "answer" {\n  value = rest_object.thing.response\n}\n`);
    const refused = await refusal('plan');

    expect(held).toContain('response = (sensitive value)');
    expect(planned).toContain('response: (sensitive value) -> (sensitive value)');
    expect(refused).toContain('output "answer" holds a sensitive value; write sensitive = true to export it');
    expect(`${held}${planned}${refused}`).not.toContain('s3cret');
  });

  it('prints no sensitive address of the provider block where a request fails', async () => {
    const base = `variable "base" {\n  default   = "${server.url}/s3cret-tenant"\n  sensitive = true\n}\n`;
    await configure(`${base}provider "http" {\n  url       = var.base\n  retry_max = 0\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const { stdout, stderr } = await failure('apply', '--yes');

    expect(stderr).toContain('rest_object failed to create; a value given to it is sensitive, so the reason is not shown');
    expect(`${stdout}${stderr}`).not.toContain('s3cret');
  });

  it('gets an OAuth2 token with a secret from a sensitive variable, and sends it with each request', async () => {
    const secret = 'variable "secret" {\n  default   = "s3cret"\n  sensitive = true\n}\n';
    server.answers('/token', { body: '{"access_token":"t1","token_type":"bearer"}' }, 'POST');
    const block = `provider "http" {\n  url                 = "${server.url}"\n  oauth_token_url     = "${server.url}/token"\n  oauth_client_id     = "app"\n  oauth_client_secret = var.secret\n}\n`;
    await configure(`${secret}${block}${THING}`);
    await clayOutput(dir, 'init');

    await clayOutput(dir, 'apply', '--yes');

    expect(server.asked.map(({ method, path: at, headers }) => `${method} ${at} ${headers.authorization}`)).toEqual([
      `POST /token Basic ${Buffer.from('app:s3cret').toString('base64')}`,
      'POST /things Bearer t1',
      'GET /things/7 Bearer t1',
    ]);
  });

  it('refuses in validate a password with no username, saying why though the password is sensitive', async () => {
    await configure(`provider "http" {\n  url      = "${server.url}"\n  password = "pw"\n}\n${THING}`);
    await clayOutput(dir, 'init');

    const refused = await refusal('validate');

    expect(refused).toContain('provider "http" "password" is set and "username" is not; basic auth sends a password only with a username');
    expect(refused).toContain('on main.clay line 4, in provider "http":');
  });

  it('stops the apply where no provider block says where the API is', async () => {
    await configure(THING);
    await clayOutput(dir, 'init');

    const refused = await refusal('apply', '--yes');

    expect(refused).toContain('rest_object needs the address of its API: set "url" in a provider "http" block');
    expect(server.asked).toEqual([]);
  });
});

const fixture = (name: string) => path.join(__dirname, '../../../../../tests/tls', name);

describe('a rest_object over TLS', () => {
  let dir: string;
  let server: AnsweringServer;

  const configure = (lines: string[], url = server.url) => fs.writeFile(path.join(dir, 'main.clay'), `${USE}provider "http" {\n  url = "${url}"\n${lines.join('\n')}\n}\n${THING}`);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-rest-object-tls-'));
    await fs.mkdir(path.join(dir, 'certs'));
    for (const name of ['ca.pem', 'client.pem', 'client.key', 'server.key']) await fs.copyFile(fixture(name), path.join(dir, 'certs', name));
    server = await AnsweringServer.start({ tls: true, askClient: true });
    server.answers('/things', { status: 201, body: '{"id":7}' }, 'POST');
    server.answers('/things/7', { body: '{"id":7,"name":"a","size":3}' }, 'GET');
  });

  afterEach(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('trusts the CA and shows the client certificate the provider block gives, read with file()', async () => {
    await configure([
      '  ca_certificate_pem     = file("certs/ca.pem")',
      '  client_certificate_pem = file("certs/client.pem")',
      '  client_key_pem         = file("certs/client.key")',
    ]);
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');

    expect(applied).toContain('name = "a"');
    expect(server.asked.map(({ method }) => method)).toEqual(['POST', 'GET']);
  });

  const CA = '  ca_certificate_pem     = file("certs/ca.pem")';
  const CERT = '  client_certificate_pem = file("certs/client.pem")';
  const KEY = '  client_key_pem         = file("certs/client.key")';

  it.each([
    [
      'a key that is not the certificate’s',
      [CA, CERT, '  client_key_pem = file("certs/server.key")'],
      'provider "http" "client_key_pem" is not the key of the first certificate in provider "http" "client_certificate_pem"',
    ],
    ['a file name in place of the key', [CA, CERT, '  client_key_pem = "certs/client.key"'], 'provider "http" "client_key_pem" holds no PEM text; give the text itself'],
    ['a key with no certificate', [CA, KEY], 'provider "http" "client_key_pem" is set and "client_certificate_pem" is not'],
    ['a CA that is a key', ['  ca_certificate_pem = file("certs/client.key")', CERT, KEY], 'provider "http" "ca_certificate_pem" holds a PRIVATE KEY block'],
  ])('says why it refuses %s, though the key is sensitive', async (_title, lines, reason) => {
    await configure(lines);
    await clayOutput(dir, 'init');

    const { stderr } = await failureIn(dir, 'plan');

    expect(stderr).toContain(reason);
    expect(server.asked).toEqual([]);
  });

  it('says why it refuses a setting beside the sensitive key, and hides it where that setting is sensitive too', async () => {
    await configure([CA, CERT, KEY, '  retry_max = 101']);
    await clayOutput(dir, 'init');
    const shown = await failureIn(dir, 'plan');
    await configure([CA, CERT, KEY, '  retry_max = var.tries']);
    await fs.appendFile(path.join(dir, 'main.clay'), 'variable "tries" {\n  default   = 101\n  sensitive = true\n}\n');
    const hidden = await failureIn(dir, 'plan');

    expect(shown.stderr).toContain('provider "http" "retry_max" is 101; it takes 0 to 100 tries');
    expect(hidden.stderr).toContain('a value given to it is sensitive, so the reason is not shown');
    expect(hidden.stderr).not.toContain('101');
  });

  it('says why it refuses a client certificate where no address is https, though the key is sensitive', async () => {
    await configure([CERT, KEY], 'http://127.0.0.1:1');
    await clayOutput(dir, 'init');

    const { stderr } = await failureIn(dir, 'plan');

    expect(stderr).toContain('provider "http" "client_certificate_pem" is set, and neither "url" nor "oauth_token_url" is https, which it is for');
  });

  it('refuses a file name given in place of the CA text, with the position of the provider block', async () => {
    await configure(['  ca_certificate_pem = "certs/ca.pem"']);
    await clayOutput(dir, 'init');

    const { stderr } = await failureIn(dir, 'plan');

    expect(stderr).toContain('provider "http" "ca_certificate_pem" holds no PEM text; give the text itself, which file() reads from a file');
    expect(stderr).toContain('on main.clay line 4, in provider "http":');
    expect(server.asked).toEqual([]);
  });
});
