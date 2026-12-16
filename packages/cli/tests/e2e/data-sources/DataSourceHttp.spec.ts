import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AnsweringServer } from '../../../../../tests/answeringServer';
import { clay, clayOutput } from '../helpers';

const USE = 'clay {\n  providers = { http = "@clay/provider-http" }\n}\n';

describe('an http data source, from the package that comes with Clay', () => {
  let dir: string;
  let server: AnsweringServer;

  const configure = (url: string, settings = '') =>
    fs.writeFile(
      path.join(dir, 'main.clay'),
      `${USE}data "http" "greeting" {\n  url = "${url}"\n${settings}}\noutput "body" {\n  value = data.http.greeting.response_body\n}\noutput "status" {\n  value = data.http.greeting.status_code\n}\n`
    );

  const refusal = async (...args: string[]): Promise<string> => {
    try {
      await promisify(execFile)('node', [clay, ...args], { cwd: dir });
    } catch (error) {
      return stripVTControlCharacters((error as { stderr: string }).stderr);
    }

    throw new Error('Expected the command to fail');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-data-http-'));
    server = await AnsweringServer.start();
  });

  afterEach(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reads what the address answers, with nothing installed', async () => {
    server.answers('/greeting', { body: 'hello' });
    await configure(`${server.url}/greeting`);
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');

    expect(applied).toContain('body = "hello"');
    expect(applied).toContain('status = 200');
    expect(server.asked).toMatchObject([{ method: 'GET', path: '/greeting' }]);
  });

  it('tries a read again as its retry settings say', async () => {
    server.answers('/greeting', { status: 503, afterwards: () => server.answers('/greeting', { body: 'hello' }) });
    await configure(`${server.url}/greeting`, '  retry_max      = 1\n  retry_wait_min = 0\n  retry_wait_max = 0\n');
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');

    expect(applied).toContain('body = "hello"');
    expect(server.asked).toHaveLength(2);
  });

  it.each([
    ['response_body', 's3cr3t'],
    ['response_body_base64', 'czNjcjN0'],
    ['response_headers', 's3cr3t'],
  ])('keeps %s sensitive where the request body is, as a server may give it back', async (name, given) => {
    server.answers('/greeting', { headers: { 'x-sent': 's3cr3t' }, body: 's3cr3t' });
    const configured = (value: string) =>
      fs.writeFile(
        path.join(dir, 'main.clay'),
        `${USE}variable "token" {\n  default   = "s3cr3t"\n  sensitive = true\n}\ndata "http" "greeting" {\n  url = "${server.url}/greeting"\n  method = "POST"\n  request_body = ${value}\n}\noutput "o" {\n  value = data.http.greeting.${name}\n}\n`
      );
    await configured('var.token');
    await clayOutput(dir, 'init');

    const refused = await refusal('plan');
    await configured('"hi"');
    const shown = await clayOutput(dir, 'plan');

    expect(refused).toContain('output "o" holds a sensitive value; write sensitive = true to export it');
    expect(refused).not.toContain(given);
    expect(shown).toContain(given);
  });

  it('gives a body that is not UTF-8 only in base64', async () => {
    server.answers('/greeting', { body: Buffer.from([0x61, 0xff]) });
    await configure(`${server.url}/greeting`);
    await fs.appendFile(path.join(dir, 'main.clay'), 'output "bytes" {\n  value = data.http.greeting.response_body_base64\n}\n');
    await clayOutput(dir, 'init');

    const applied = await clayOutput(dir, 'apply', '--yes');

    expect(applied).toContain('body = null');
    expect(applied).toContain('bytes = "Yf8="');
  });

  it('stops the plan where the address answers outside 2xx', async () => {
    await configure(`${server.url}/missing`);
    await clayOutput(dir, 'init');

    const refused = await refusal('plan');

    expect(refused).toContain(`Planning failed: GET ${server.url}/missing answered 404\n\n  on main.clay line 4, in data "http" "greeting":`);
  });

  it('says why a read failed beside a sensitive header, and hides it where the url is sensitive', async () => {
    const TOKEN = 'variable "token" {\n  default   = "s3cr3t"\n  sensitive = true\n}\n';
    await configure(`${server.url}/missing`, '  request_headers = { authorization = var.token }\n');
    await fs.appendFile(path.join(dir, 'main.clay'), TOKEN);
    await clayOutput(dir, 'init');
    const shown = await refusal('plan');
    await configure('${var.token}');
    await fs.appendFile(path.join(dir, 'main.clay'), TOKEN.replace('s3cr3t', `${server.url}/missing`));
    const hidden = await refusal('plan');

    expect(shown).toContain(`Planning failed: GET ${server.url}/missing answered 404`);
    expect(hidden).toContain('http failed to read; a value given to it is sensitive, so the reason is not shown');
    expect(hidden).not.toContain('/missing');
  });

  it('follows a redirect to another server, with no header that may hold a secret', async () => {
    const other = await AnsweringServer.start();
    try {
      server.answers('/greeting', { status: 302, headers: { location: `${other.url}/moved` } });
      other.answers('/moved', { body: 'hello' });
      await configure(`${server.url}/greeting`, '  request_headers = { x-api-key = "k" }\n');
      await clayOutput(dir, 'init');

      const applied = await clayOutput(dir, 'apply', '--yes');

      expect(applied).toContain('body = "hello"');
      expect(server.asked[0].headers).toHaveProperty('x-api-key', 'k');
      expect(other.asked).toHaveLength(1);
      expect(other.asked[0].headers).not.toHaveProperty('x-api-key');
    } finally {
      await other.stop();
    }
  });

  it('says where a redirect led, but not beside a sensitive header, as the server may give it back', async () => {
    // In base64, which no search for the value finds.
    server.answers('/greeting', { status: 302, headers: { location: '/login/czNjcjN0' } });
    const configured = async (value: string) => {
      await configure(`${server.url}/greeting`, `  request_headers = { authorization = ${value} }\n`);
      await fs.appendFile(path.join(dir, 'main.clay'), 'variable "token" {\n  default   = "s3cr3t"\n  sensitive = true\n}\n');
    };
    await configured('"hi"');
    await clayOutput(dir, 'init');
    const shown = await refusal('plan');
    await configured('var.token');
    const shorter = await refusal('plan');

    expect(shown).toContain(`GET ${server.url}/greeting was redirected, and ${server.url}/login/czNjcjN0 answered 404`);
    expect(shorter).toContain(`GET ${server.url}/greeting was redirected, and the address it led to answered 404`);
    expect(shorter).not.toContain('login');
  });

  it('reads over TLS with the CA and the client certificate it is given, read with file()', async () => {
    const secure = await AnsweringServer.start({ tls: true, askClient: true });
    try {
      secure.answers('/greeting', { body: 'hello' });
      for (const name of ['ca.pem', 'client.pem', 'client.key', 'server.key']) await fs.copyFile(path.join(__dirname, '../../../../../tests/tls', name), path.join(dir, name));
      const settings = (key: string) => `  ca_certificate_pem = file("ca.pem")\n  client_certificate_pem = file("client.pem")\n  client_key_pem = file("${key}")\n`;
      await configure(`${secure.url}/greeting`, settings('client.key'));
      await clayOutput(dir, 'init');

      const applied = await clayOutput(dir, 'apply', '--yes');
      await configure(`${secure.url}/greeting`, settings('server.key'));
      const refused = await refusal('validate');

      expect(applied).toContain('body = "hello"');
      expect(refused).toContain('http "client_key_pem" is not the key of the first certificate in http "client_certificate_pem"');
      expect(refused).toContain('in data "http" "greeting":');
      expect(secure.asked).toHaveLength(1);
    } finally {
      await secure.stop();
    }
  });
});
