import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput, orchestratorIn, placeOf } from '../helpers';

const DECLARED = [
  'variable "name" { default = "a" }',
  'locals { label = "b" }',
  'resource "null_resource" "main" {}',
  'data "local_file" "file" { path = "main.clay" }',
  'module "child" { source = "./child" }',
].join('\n');

describe('a reference to a name one typo from a declared one', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-did-you-mean-'));
    await fs.mkdir(path.join(dir, 'child'));
    await fs.writeFile(path.join(dir, 'child', 'main.clay'), 'variable "inner" { default = 1 }\noutput "result" { value = 1 }', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a variable', 'var.nmae', 'variable "nmae" is not defined; did you mean "name"?'],
    ['a local', 'local.lable', 'local "lable" is not defined; did you mean "label"?'],
    ['a resource by its name', 'null_resource.mian.id', '"null_resource.mian" is not declared in the configuration; did you mean "null_resource.main"?'],
    ['a resource by its type', 'null_resorce.main.id', '"null_resorce.main" is not declared in the configuration; did you mean "null_resource.main"?'],
    ['a data source', 'data.local_file.flie.content', '"data.local_file.flie" is not declared in the configuration; did you mean "data.local_file.file"?'],
    ['a module', 'module.chlid.result', 'module "chlid" is not declared; did you mean "child"?'],
    ['an output of a module', 'module.child.reslut', 'module "child" has no output "reslut"; did you mean "result"?'],
  ])('says which it may mean, for %s', async (_, reference, message) => {
    const config = `${DECLARED}\noutput "o" { value = ${reference} }`;

    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({ message, position: placeOf(config, reference) });
  });

  it('says which it may mean in depends_on', async () => {
    const config = `${DECLARED}\nresource "null_resource" "after" { depends_on = [null_resource.mian] }`;

    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({ message: expect.stringContaining('did you mean "null_resource.main"?') as string });
  });

  it('names none a module declares for itself, as the caller cannot read it', async () => {
    await expect(orchestratorIn(dir).plan(`${DECLARED}\noutput "o" { value = var.iner }`)).rejects.toMatchObject({ message: 'variable "iner" is not defined' });
  });

  it('names none of another kind', async () => {
    await expect(orchestratorIn(dir).plan(`${DECLARED}\noutput "o" { value = local.nmae }`)).rejects.toMatchObject({ message: 'local "nmae" is not defined' });
  });
});

describe('a type or function name one typo from one Clay has', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-did-you-mean-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('says which it may mean, for a function', async () => {
    const config = 'output "o" { value = uppr("a") }';

    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({ message: 'There is no function "uppr"; did you mean "upper"?', position: placeOf(config, 'uppr') });
  });

  // Only the CLI registers the provisioners Clay comes with.
  it('says which it may mean, for a provisioner', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), 'resource "null_resource" "n" {\n  provisioner "local-exce" { command = "x" }\n}\n', 'utf8');

    await expect(clayOutput(dir, 'validate')).rejects.toMatchObject({
      stderr: expect.stringContaining('There is no provisioner "local-exce"; did you mean "local-exec"?') as string,
    });
  });

  it.each([
    ['a resource type', 'resource "local_fiel" "f" { path = "a" }', 'No provider handles "local_fiel"; did you mean "local_file"? If its provider'],
    ['a data source type', 'data "local_fiel" "f" { path = "a" }', 'No provider reads data source "local_fiel"; did you mean "local_file"? If its provider'],
    ['a provider block', 'provider "locla" {}', 'No provider is named "locla"; did you mean "local"? If its provider'],
  ])('says which it may mean, for %s', async (_, config, message) => {
    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({ message: expect.stringContaining(message) as string });
  });

  it('says which it may mean, for a provider a module call passes', async () => {
    await fs.mkdir(path.join(dir, 'child'));
    await fs.writeFile(path.join(dir, 'child', 'main.clay'), '', 'utf8');
    const config = 'module "child" {\n  source    = "./child"\n  providers = { lcoal = lcoal }\n}';

    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({
      message: expect.stringContaining('No provider is named "lcoal"; did you mean "local"? If its provider') as string,
      position: placeOf(config, 'lcoal'),
    });
  });

  it('ends the sentence where none is close', async () => {
    await expect(orchestratorIn(dir).plan('resource "zzz" "f" {}')).rejects.toMatchObject({
      message: expect.stringContaining('No provider handles "zzz". If its provider') as string,
    });
  });
});

describe('an attribute name one typo from one its block or type has', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-did-you-mean-'));
    await fs.mkdir(path.join(dir, 'child'));
    await fs.writeFile(path.join(dir, 'child', 'main.clay'), 'variable "text" {}', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['set in a resource', 'resource "local_file" "f" {\n  path    = "a"\n  contnet = "x"\n}', 'local_file has no attribute "contnet"; did you mean "content"?', 'contnet'],
    [
      'read from a resource',
      'resource "null_resource" "n" {}\noutput "o" { value = null_resource.n.ids }',
      'null_resource has no attribute "ids"; did you mean "id"?',
      'null_resource.n.ids',
    ],
    ['given to a module', 'module "child" {\n  source = "./child"\n  txet   = "x"\n}', 'module "child" has no variable "txet"; did you mean "text"?', 'txet'],
    [
      'named in ignore_changes',
      'resource "local_file" "f" {\n  path    = "a"\n  content = "x"\n  lifecycle { ignore_changes = [contnet] }\n}',
      'ignore_changes names "contnet", which local_file does not have; did you mean "content"?',
      'contnet]',
    ],
    [
      'set in an object a type names',
      'variable "v" {\n  type    = object({ name = string })\n  default = { nmae = "a" }\n}',
      'variable "v" has no attribute "nmae" in v; did you mean "name"?',
      '',
    ],
  ])('says which it may mean, %s', async (_, config, message, needle) => {
    const refused = orchestratorIn(dir).plan(config);

    await expect(refused).rejects.toMatchObject({ message: expect.stringContaining(message) as string });
    if (needle) await expect(refused).rejects.toMatchObject({ position: placeOf(config, needle) });
  });

  // Only the CLI registers the providers that come with Clay as packages.
  it('says which it may mean, set in a provider block', async () => {
    const config = 'clay {\n  providers = { http = "@clay/provider-http" }\n}\nprovider "http" {\n  timout = 1\n}\n';
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

    await expect(clayOutput(dir, 'validate')).rejects.toMatchObject({
      stderr: expect.stringContaining('provider "http" has no attribute "timout"; did you mean "timeout"?') as string,
    });
  });

  it('suggests no attribute that only the provider sets', async () => {
    await expect(orchestratorIn(dir).plan('resource "local_file" "f" {\n  path    = "a"\n  content = "x"\n  ids     = "1"\n}')).rejects.toMatchObject({
      message: 'local_file has no attribute "ids"',
    });
  });
});

describe('a word of the language one typo from the one meant', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-did-you-mean-'));
    await fs.mkdir(path.join(dir, 'child'));
    await fs.writeFile(path.join(dir, 'child', 'main.clay'), 'variable "text" { default = "a" }', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['a block of a file', 'resourse "null_resource" "n" {}', 'Unexpected token: resourse; did you mean "resource"?', 'resourse'],
    ['a block in a resource', 'resource "null_resource" "n" {\n  lifecyle {}\n}', 'resource "null_resource" "n" has no block "lifecyle"; did you mean "lifecycle"?', 'lifecyle'],
    [
      'a labelled block in a resource',
      'resource "null_resource" "n" {\n  provisoner "local-exec" {}\n}',
      'resource "null_resource" "n" has no block "provisoner"; did you mean "provisioner"?',
      'provisoner',
    ],
    ['a meta-argument of a resource', 'resource "null_resource" "n" {\n  conut = 1\n}', 'null_resource has no attribute "conut"; did you mean "count"?', 'conut'],
    [
      'a meta-argument of a data source',
      'data "local_file" "f" {\n  path     = "a"\n  for_eahc = {}\n}',
      'local_file has no attribute "for_eahc"; did you mean "for_each"?',
      'for_eahc',
    ],
    ['the alias of a provider', 'provider "local" {\n  alais = "b"\n}', 'provider "local" has no attribute "alais"; did you mean "alias"?', 'alais'],
    ['a meta-argument of a module call', 'module "child" {\n  source = "./child"\n  coutn  = 1\n}', 'module "child" has no variable "coutn"; did you mean "count"?', 'coutn'],
  ])('says which it may mean, for %s', async (_, config, message, needle) => {
    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({ message, position: placeOf(config, needle) });
  });

  // A name a body takes no block of, followed by `{`, is most likely an attribute whose `=` is missing.
  it('looks for the = where no block is close', async () => {
    const config = 'resource "null_resource" "n" {\n  triggers {}\n}';

    await expect(orchestratorIn(dir).plan(config)).rejects.toMatchObject({ message: "Expect '=' after attribute name." });
  });
});

describe('a key one typo from one an object has', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-did-you-mean-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const refusal = (config: string) => orchestratorIn(dir).plan(config);

  it('says which it may mean, read from an object', async () => {
    const config = 'variable "o" { default = { name = "a" } }\noutput "o" { value = var.o.nmae }';

    await expect(refusal(config)).rejects.toMatchObject({ message: 'var.o has no key "nmae"; did you mean "name"?', position: placeOf(config, 'var.o.nmae') });
  });

  it('says which it may mean, read from an object not known yet', async () => {
    const config = 'resource "random_string" "r" { length = 4 }\noutput "o" { value = (random_string.r.result == "" ? { name = "a" } : { name = "b" }).nmae }';

    await expect(refusal(config)).rejects.toMatchObject({ message: expect.stringContaining('has no key "nmae"; did you mean "name"?') as string });
  });

  // The keys of a map are its data, not names the configuration declares.
  it('names no key of a map', async () => {
    const config = 'variable "m" {\n  type    = map(string)\n  default = { name = "a" }\n}\noutput "o" { value = var.m.nmae }';

    await expect(refusal(config)).rejects.toMatchObject({ message: 'var.m has no key "nmae"' });
  });

  it('names no key of a sensitive object not known yet', async () => {
    const config =
      'resource "random_string" "r" { length = 4 }\nvariable "o" {\n  default   = { name = "a" }\n  sensitive = true\n}\noutput "o" {\n  value     = (random_string.r.result == "" ? var.o : var.o).nmae\n  sensitive = true\n}';

    await expect(refusal(config)).rejects.toMatchObject({ message: expect.stringMatching(/has no key "nmae"$/) as string });
  });

  it('names no key of a sensitive object', async () => {
    const config = 'variable "o" {\n  default   = { name = "a" }\n  sensitive = true\n}\noutput "o" {\n  value     = var.o.nmae\n  sensitive = true\n}';

    await expect(refusal(config)).rejects.toMatchObject({ message: 'var.o has no key "nmae"' });
  });
});
