import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn, placeOf } from '../helpers';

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
