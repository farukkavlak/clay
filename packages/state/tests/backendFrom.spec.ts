import { BackendBlock, ConfigError, parseModule } from '@clay/parser';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { backendFrom, HttpBackend, LocalBackend } from '../src';
import { Environment } from '../src/backends/settings';

const dir = path.resolve('/project');

const blockOf = (body: string, type = 'local') => parseModule([{ file: 'main.clay', content: `clay {\n  backend "${type}" {\n    ${body}\n  }\n}` }])[0] as BackendBlock;

const http = (body: string) => blockOf(body, 'http');

const errorOf = (block: BackendBlock, env: Environment = {}): ConfigError => {
  try {
    backendFrom(block, dir, env);
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected the block to be refused');
};

const blockAt = (place: string) => blockOf(`path = "${place}"`);

const refusedAt = (place: string, problem: string) => {
  const error = errorOf(blockAt(place));

  expect(error.message).toBe(`path of backend "local" is "${place}", ${problem}`);
  expect(error.position).toMatchObject({ line: 3, column: 12 });
};

describe('backendFrom', () => {
  it('keeps the state next to the configuration where no block names a place', () => {
    const backend = backendFrom(undefined, dir, {});

    expect(backend).toBeInstanceOf(LocalBackend);
    expect(backend.location).toBe(path.join(dir, 'clay.state.json'));
  });

  it('keeps it there where the block names none', () => {
    expect(backendFrom(blockOf(''), dir, {}).location).toBe(path.join(dir, 'clay.state.json'));
  });

  it('reads a path from the working directory', () => {
    expect(backendFrom(blockOf('path = "deep/s.json"'), dir, {}).location).toBe(path.join(dir, 'deep', 's.json'));
  });

  it('reads a path out of the working directory', () => {
    expect(backendFrom(blockOf('path = "../s.json"'), dir, {}).location).toBe(path.join(path.dirname(dir), 's.json'));
  });

  it('takes an absolute path as it is', () => {
    const elsewhere = path.resolve('/elsewhere/s.json');

    expect(backendFrom(blockOf(`path = "${elsewhere}"`), dir, {}).location).toBe(elsewhere);
  });

  it.each([
    ['a number', 'path = 1', 'path of backend "local" is a string written out'],
    ['a template', 'path = "${1}"', 'path of backend "local" is a string written out'],
    ['one with a NUL character', String.raw`path = "a\u0000b"`, 'path of backend "local" has a NUL character, which no path holds'],
    ['nothing', 'path = ""', 'path of backend "local" must not be empty'],
    ['a configuration file', 'path = "main.clay"', 'path of backend "local" is "main.clay", and a file ending in .clay is configuration'],
    ['one in another case', 'path = "MAIN.Clay"', 'path of backend "local" is "MAIN.Clay", and a file ending in .clay is configuration'],
  ])('refuses %s as a path, at the value', (_title, body, message) => {
    const error = errorOf(blockOf(body));

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 3, column: 12 });
  });

  it('refuses an attribute the backend does not take, at its name', () => {
    const error = errorOf(blockOf('bucket = "b"'));

    expect(error.message).toBe('backend "local" takes only "path", not "bucket"');
    expect(error.position).toMatchObject({ line: 3, column: 5 });
  });

  it.each(['s3', 'toString'])('refuses the type %s at its label', (type) => {
    const error = errorOf(blockOf('', type));

    expect(error.message).toBe(`Clay has no backend "${type}"; it has "local", "http", and a provider's store has two labels, as backend "aws" "s3"`);
    expect(error.position).toMatchObject({ line: 2, column: 11 });
  });

  describe('a local path that another state owns', () => {
    it.each(['s.json.lock', 'a/S.LOCK'])('refuses the lock %s', (place) => {
      refusedAt(place, 'and a name ending in .lock is what Clay keeps beside a state');
    });

    it.each(['s.lock.json', 'clay.workspaces/s.json', 'clay.workspaces/not_a_name/s.json', 'clay.workspaces/dev/more/s.json'])('takes %s', (place) => {
      expect(backendFrom(blockAt(place), dir, {}).location).toContain(place.split('/').at(-1));
    });
  });

  it.each(['.bak', '.journal', '.tmp', '.unsaved'])('refuses a local path ending in %s, which sits beside a state', (suffix) => {
    const error = errorOf(blockOf(`path = "s.json${suffix}"`));

    expect(error.message).toBe(`path of backend "local" is "s.json${suffix}", and a name ending in ${suffix} is what Clay keeps beside a state`);
  });

  it.each(['clay.workspaces/dev/s.json', 'a/CLAY.Workspaces/Dev/s.json'])('refuses the local path %s, the state of a workspace', (place) => {
    const error = errorOf(blockOf(`path = "${place}"`));

    expect(error.message).toBe(`path of backend "local" is "${place}", which is where Clay keeps the state of workspace "dev"`);
    expect(error.position).toMatchObject({ line: 3, column: 12 });
  });

  it('refuses a local path that a workspace folder around the root makes the state of a workspace', () => {
    expect(() => backendFrom(blockOf('path = "s.json"'), path.join(dir, 'clay.workspaces', 'dev'), {})).toThrow('which is where Clay keeps the state of workspace "dev"');
  });

  it.each([
    ['no block', undefined],
    ['a block with no path', blockOf('')],
  ])('refuses the default state inside a folder of workspaces, with %s', (_title, block) => {
    const inside = path.join(dir, 'clay.workspaces', 'dev');

    expect(() => backendFrom(block, inside, {})).toThrow(`${path.join(inside, 'clay.state.json')} is where Clay keeps the state of workspace "dev"`);
  });

  it('refuses a local path that comes to a workspace state only once it is resolved', () => {
    const error = errorOf(blockOf('path = "clay.workspaces/dev/a/../s.json"'));

    expect(error.message).toBe('path of backend "local" is "clay.workspaces/dev/a/../s.json", which is where Clay keeps the state of workspace "dev"');
  });

  describe('of type http', () => {
    const ADDRESSES = 'address = "https://state.example/s"\n    lock_address = "https://state.example/l"';

    it('keeps the state at its address', () => {
      const backend = backendFrom(http(ADDRESSES), dir, {});

      expect(backend).toBeInstanceOf(HttpBackend);
      expect(backend.location).toBe('https://state.example/s');
    });

    it.each([
      ['address', 'lock_address = "https://state.example/l"'],
      ['lock_address', 'address = "https://state.example/s"'],
    ])('refuses a block with no %s, at its label', (name, body) => {
      const error = errorOf(http(body));

      expect(error.message).toBe(`backend "http" needs "${name}"`);
      expect(error.position).toMatchObject({ line: 2, column: 11 });
    });

    it.each([
      ['a number', 'address = 1', 'address of backend "http" is a string written out'],
      ['nothing', 'address = ""', 'address of backend "http" must not be empty'],
      ['no URL', 'address = "state"', 'address of backend "http" is "state", which is not a URL'],
      ['another scheme', 'address = "ftp://state.example/s"', 'address of backend "http" is "ftp://state.example/s"; it takes an http or https address'],
      ['credentials', 'address = "https://me:secret@state.example/s"', 'address of backend "http" holds credentials, which would be printed wherever the address is'],
      ['a user alone', 'address = "https://me@state.example/s"', 'address of backend "http" holds credentials, which would be printed wherever the address is'],
    ])('refuses %s as an address, at the value', (_title, body, message) => {
      const error = errorOf(http(`${body}\n    lock_address = "https://state.example/l"`));

      expect(error.message).toBe(message);
      expect(error.position).toMatchObject({ line: 3, column: 15 });
    });

    it('refuses an unlock address that is no URL, at the value', () => {
      const error = errorOf(http(`${ADDRESSES}\n    unlock_address = "nowhere"`));

      expect(error.message).toBe('unlock_address of backend "http" is "nowhere", which is not a URL');
      expect(error.position).toMatchObject({ line: 5, column: 22 });
    });

    it.each([
      ['a space', 'GE T', 'is "GE T", which is no HTTP method'],
      ['a forbidden one', 'trace', 'is "trace", which opens a tunnel or echoes the request, and keeps no state'],
    ])('refuses a method with %s, at the value', (_title, method, message) => {
      const error = errorOf(http(`${ADDRESSES}\n    lock_method = "${method}"`));

      expect(error.message).toBe(`lock_method of backend "http" ${message}`);
      expect(error.position).toMatchObject({ line: 5, column: 19 });
    });

    it('refuses an attribute it does not take, naming those it does', () => {
      const error = errorOf(http(`${ADDRESSES}\n    bucket = "b"`));

      expect(error.message).toBe(
        'backend "http" takes only "address", "update_method", "lock_address", "lock_method", "unlock_address", "unlock_method", "ca_certificate", "retry_max", "retry_wait_min", "retry_wait_max", "timeout", not "bucket"'
      );
      expect(error.position).toMatchObject({ line: 5, column: 5 });
    });

    it('takes how it tries a request again, in seconds, and fills in the rest', () => {
      const { settings } = (backendFrom(http(`${ADDRESSES}\n    retry_max = 5\n    timeout = 90`), dir, {}) as HttpBackend).choice;

      expect(settings).toMatchObject({ retry_max: 5, retry_wait_min: 1, retry_wait_max: 30, timeout: 90 });
    });

    it.each([
      ['a string', 'timeout = "30"', 'timeout of backend "http" is a number written out'],
      ['a fraction', 'timeout = 1.5', 'timeout of backend "http" is 1.5, which is not a whole number'],
      ['no time', 'timeout = 0', 'timeout of backend "http" is 0; it takes 1 to 3600 seconds'],
      ['too long a wait', 'retry_wait_max = 3601', 'retry_wait_max of backend "http" is 3601; it takes 0 to 3600 seconds'],
      ['fewer than no tries', 'retry_max = -1', 'retry_max of backend "http" is -1; it takes 0 to 100 tries'],
      ['a shortest wait above the longest', 'retry_wait_min = 10\n    retry_wait_max = 5', 'retry_wait_min of backend "http" is 10, longer than retry_wait_max, 5'],
    ])('refuses %s, at the value', (_title, body, message) => {
      const error = errorOf(http(`${ADDRESSES}\n    ${body}`));
      const name = body.split(' ')[0];

      expect(error.message).toBe(message);
      expect(error.position).toMatchObject({ line: 5, column: name.length + 8 });
    });

    it.each([
      ['username', 'CLAY_HTTP_USERNAME'],
      ['password', 'CLAY_HTTP_PASSWORD'],
    ])('refuses a %s in the block, naming where it is read from, at the value', (name, variable) => {
      const error = errorOf(http(`${ADDRESSES}\n    ${name} = "secret"`));

      expect(error.message).toBe(`${name} of backend "http" is read from ${variable}, never from the configuration, which is checked in`);
      expect(error.message).not.toContain('secret');
      expect(error.position).toMatchObject({ line: 5, column: 16 });
    });
  });
});
