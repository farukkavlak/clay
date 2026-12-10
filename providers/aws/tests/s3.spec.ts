import { BackendBlock, ConfigError, parseModule } from '@clay/parser';
import { kit } from '@clay/provider';
import { backendFrom, Environment } from '@clay/state';
import { describe, expect, it } from 'vitest';

import { stores } from '../src';

const s3 = (body: string) => parseModule([{ file: 'main.clay', content: `clay {\n  backend "aws" "s3" {\n    ${body}\n  }\n}` }])[0] as BackendBlock;

const built = (block: BackendBlock, env: Environment = {}) => backendFrom(block, '/project', env, { package: '@clay/provider-aws', stores: stores(kit), guard: (work) => work() });

const errorOf = (block: BackendBlock, env: Environment = {}): ConfigError => {
  try {
    built(block, env);
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected the block to be refused');
};

const choiceOf = (body: string) => built(s3(body)).choice;

describe('the store of backend "aws" "s3"', () => {
  const PLACE = 'bucket = "b"\n    key = "env/state.json"\n    region = "eu-west-1"';

  it('keeps the state at its key in the bucket', () => {
    const backend = built(s3(PLACE));

    expect(backend.choice.type).toBe('s3');
    expect(backend.location).toBe('s3://b/env/state.json');
    expect(backend.choice.settings).toEqual({ bucket: 'b', key: 'env/state.json', region: 'eu-west-1', use_path_style: false });
  });

  it('takes an endpoint and the bucket in the path, for a server other than AWS', () => {
    const choice = choiceOf(`${PLACE}\n    endpoint = "http://127.0.0.1:9000"\n    use_path_style = true`);

    expect(choice.where).toBe('s3://b/env/state.json at http://127.0.0.1:9000/');
    expect(choice.settings).toMatchObject({ endpoint: 'http://127.0.0.1:9000/', use_path_style: true });
  });

  it.each([
    ['AWS_REGION', { AWS_REGION: 'us-east-2', AWS_DEFAULT_REGION: 'us-west-1' }],
    ['AWS_DEFAULT_REGION', { AWS_REGION: '', AWS_DEFAULT_REGION: 'us-west-1' }],
  ])('does not record a region from %s', (_name, env) => {
    const backend = built(s3('bucket = "b"\n    key = "k"'), env);

    expect(backend.choice.settings).toEqual({ bucket: 'b', key: 'k', use_path_style: false });
  });

  it('refuses a block with no region where the environment has none, at its label', () => {
    const error = errorOf(s3('bucket = "b"\n    key = "k"'), { AWS_REGION: '' });

    expect(error.message).toBe('the S3 state store needs "region" in the backend block, or AWS_REGION or AWS_DEFAULT_REGION in the environment');
    expect(error.position).toMatchObject({ line: 2, column: 17 });
  });

  it('refuses a region from the environment that is no region, naming the variable, at the label', () => {
    const error = errorOf(s3('bucket = "b"\n    key = "k"'), { AWS_REGION: 'eu west' });

    expect(error.message).toBe('AWS_REGION is "eu west", which is no region');
    expect(error.position).toMatchObject({ line: 2, column: 17 });
  });

  it.each([
    ['bucket', 'key = "k"\n    region = "eu-west-1"'],
    ['key', 'bucket = "b"\n    region = "eu-west-1"'],
  ])('refuses a block with no %s, at its label', (name, body) => {
    const error = errorOf(s3(body));

    expect(error.message).toBe(`backend "aws" "s3" needs "${name}"`);
    expect(error.position).toMatchObject({ line: 2, column: 17 });
  });

  it.each([
    ['a bucket with a slash', 'bucket = "b/c"', 'bucket of backend "aws" "s3" is "b/c", and a bucket name holds no "/"'],
    ['a key starting with a slash', 'key = "/k"', 'key of backend "aws" "s3" is "/k", which must not start or end with "/"'],
    ['a key ending with a slash', 'key = "k/"', 'key of backend "aws" "s3" is "k/", which must not start or end with "/"'],
    ['a key with an empty part', 'key = "a//k"', 'key of backend "aws" "s3" is "a//k", which must not hold "//"'],
    ['a key too long for its lock', `key = "${'k'.repeat(1020)}"`, 'key of backend "aws" "s3" would give its lock a key of 1025 bytes, and S3 takes 1024 at most'],
    ['a key too long for its lock in UTF-8', `key = "${'ü'.repeat(510)}"`, 'key of backend "aws" "s3" would give its lock a key of 1025 bytes, and S3 takes 1024 at most'],
    ['a region that is no region', 'region = "EU_WEST"', 'region of backend "aws" "s3" is "EU_WEST", which is no region'],
    ['an endpoint that is no URL', 'endpoint = "s3.local"', 'endpoint of backend "aws" "s3" is "s3.local", which is not a URL'],
    ['an endpoint of another scheme', 'endpoint = "ftp://s3.local"', 'endpoint of backend "aws" "s3" is "ftp://s3.local"; it takes an http or https address'],
    ['an endpoint with credentials', 'endpoint = "https://me:secret@s3.local"', 'endpoint of backend "aws" "s3" holds credentials, which would be printed wherever the address is'],
    ['a path style that is no boolean', 'use_path_style = "yes"', 'use_path_style of backend "aws" "s3" is true or false written out'],
  ])('refuses %s, at the value', (_title, line, message) => {
    const [name] = line.split(' ');
    const others = PLACE.split('\n    ').filter((setting) => !setting.startsWith(`${name} `));
    const error = errorOf(s3([line, ...others].join('\n    ')));

    expect(error.message).toBe(message);
    expect(error.position).toMatchObject({ line: 3, column: name.length + 8 });
  });

  it.each([
    ['access_key', 'AWS_ACCESS_KEY_ID'],
    ['secret_key', 'AWS_SECRET_ACCESS_KEY'],
    ['token', 'AWS_SESSION_TOKEN'],
  ])('refuses %s in the block, naming where it is read from, at the value', (name, variable) => {
    const error = errorOf(s3(`${PLACE}\n    ${name} = "secret"`));

    expect(error.message).toBe(`${name} of backend "aws" "s3" is read from ${variable}, a profile or a role, never from the configuration, which is checked in`);
    expect(error.position).toMatchObject({ line: 6, column: name.length + 8 });
  });

  it('takes the longest key S3 holds with its lock', () => {
    expect(choiceOf(PLACE.replace('key = "env/state.json"', `key = "${'k'.repeat(1019)}"`)).settings).toMatchObject({ key: 'k'.repeat(1019) });
  });

  it('refuses an attribute it does not take, naming those it does', () => {
    const error = errorOf(s3(`${PLACE}\n    profile = "work"`));

    expect(error.message).toBe('backend "aws" "s3" takes only "bucket", "region", "endpoint", "use_path_style", "key", not "profile"');
    expect(error.position).toMatchObject({ line: 6, column: 15 });
  });
});
