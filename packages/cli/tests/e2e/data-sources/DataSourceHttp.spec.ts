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
});
