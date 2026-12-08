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

describe('a rest_object, from the package that comes with Clay', () => {
  let dir: string;
  let server: AnsweringServer;

  const configure = (text: string) => fs.writeFile(path.join(dir, 'main.clay'), `${USE}${text}`);

  const refusal = async (...args: string[]): Promise<string> => {
    try {
      await promisify(execFile)('node', [clay, ...args], { cwd: dir });
    } catch (error) {
      return stripVTControlCharacters((error as { stderr: string }).stderr);
    }

    throw new Error('Expected the command to fail');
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

  it('plans to make it again where the server has lost it', async () => {
    await configure(`provider "http" {\n  url = "${server.url}"\n}\n${THING}`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    server.answers('/things/7', { status: 404 }, 'GET');

    const planned = await clayOutput(dir, 'plan');

    expect(planned).toContain('rest_object.thing will be created');
  });

  it('refuses a path that leads out of the API, with its position', async () => {
    await configure(`provider "http" {\n  url = "${server.url}/v1"\n}\n${THING.replace('"/things"', '"/../admin"')}`);
    await clayOutput(dir, 'init');

    const refused = await refusal('plan');

    expect(refused).toContain('rest_object "path" is "/../admin"; it takes a path such as "/things"');
    expect(refused).toContain('on main.clay line 7, in resource "rest_object" "thing":');
    expect(server.asked).toEqual([]);
  });

  it('stops the apply where no provider block says where the API is', async () => {
    await configure(THING);
    await clayOutput(dir, 'init');

    const refused = await refusal('apply', '--yes');

    expect(refused).toContain('rest_object needs the address of its API: set "url" in a provider "http" block');
    expect(server.asked).toEqual([]);
  });
});
