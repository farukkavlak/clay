import { types } from '@clay/provider';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { orchestratorIn } from '../helpers';

describe('a local_file data source', () => {
  let dir: string;

  const newOrchestrator = () => orchestratorIn(dir);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-data-file-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // The resource of the same type requires content; the data source does not.
  it('reads the content of a file, given only its path', async () => {
    await fs.writeFile(path.join(dir, 'name.txt'), 'clay', 'utf8');
    const config = `
      data "local_file" "name" { path = "${path.join(dir, 'name.txt')}" }
      output "greeting" { value = "hello \${data.local_file.name.content}" }
    `;

    const { outputs } = await newOrchestrator().plan(config);

    expect(outputs.greeting.new?.value).toBe('hello clay');
  });

  it('reads back the path it was given', async () => {
    const file = path.join(dir, 'name.txt');
    await fs.writeFile(file, 'clay', 'utf8');
    const config = `
      data "local_file" "name" { path = "${file}" }
      output "from" { value = "read \${data.local_file.name.path}" }
    `;

    const { outputs } = await newOrchestrator().plan(config);

    expect(outputs.from.new?.value).toBe(`read ${file}`);
  });

  it('reads the whole data source when the reference names no attribute', async () => {
    const file = path.join(dir, 'name.txt');
    await fs.writeFile(file, 'clay', 'utf8');
    const config = `data "local_file" "name" { path = "${file}" }\noutput "file" { value = data.local_file.name }`;

    const { outputs } = await newOrchestrator().plan(config);

    expect(outputs.file.new?.value).toEqual({ path: file, content: 'clay', content_base64: 'Y2xheQ==' });
    expect(outputs.file.new?.type).toEqual(types.object({ path: types.string, content: types.string, content_base64: types.string }));
  });

  it('gives a file that is not UTF-8 only in base64', async () => {
    const file = path.join(dir, 'binary.dat');
    await fs.writeFile(file, Buffer.from([0x61, 0xff]));
    const config = `data "local_file" "bin" { path = "${file}" }\noutput "file" { value = data.local_file.bin }`;

    const { outputs } = await newOrchestrator().plan(config);

    expect(outputs.file.new?.value).toEqual({ path: file, content: null, content_base64: 'Yf8=' });
  });

  it('refuses an index on a data source with no count', async () => {
    await fs.writeFile(path.join(dir, 'd.txt'), 'd', 'utf8');
    const config = `data "local_file" "d" { path = "${path.join(dir, 'd.txt')}" }\noutput "o" { value = data.local_file.d[0].content }`;

    await expect(newOrchestrator().plan(config)).rejects.toMatchObject({
      message: 'data.local_file.d has no count, so it takes no index',
      position: { file: 'main.clay', line: 2, column: 22 },
    });
  });

  it('refuses a file that is not there, placed in its block', async () => {
    const missing = path.join(dir, 'missing.txt');

    await expect(newOrchestrator().plan(`data "local_file" "f" { path = "${missing}" }`)).rejects.toMatchObject({
      message: `local_file cannot read "${missing}": there is no such file`,
      block: 'data "local_file" "f"',
      position: { file: 'main.clay', line: 1, column: 1 },
    });
  });

  // The error's place names the module, so the message uses the name as written in it.
  it.each([
    ['at the root', (config: string) => config],
    ['in a module', () => 'module "m" { source = "./m" }'],
    ['in a module, though its caller declares one', () => 'data "local_file" "nope" { path = "main.clay" }\nmodule "m" { source = "./m" }'],
  ])('names by its address a data source it cannot find %s', async (_, root) => {
    const config = 'output "o" { value = data.local_file.nope.content }';
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), config, 'utf8');

    await expect(newOrchestrator().plan(root(config))).rejects.toMatchObject({ message: '"data.local_file.nope" is not declared in the configuration' });
  });

  it.each([
    ['with no count', '', 'f'],
    ['with a count', 'count = 1', 'f[0]'],
  ])('reads the data source of the module it is written in, where the caller has one of the same name, %s', async (_, count, own) => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'root.txt'), 'root', 'utf8');
    await fs.writeFile(path.join(dir, 'm', 'module.txt'), 'module', 'utf8');
    await fs.writeFile(
      path.join(dir, 'm', 'main.clay'),
      `data "local_file" "f" { path = "${path.join(dir, 'm', 'module.txt')}" }\noutput "content" { value = data.local_file.f.content }`,
      'utf8'
    );
    const config = `
      data "local_file" "f" {
        ${count}
        path = "${path.join(dir, 'root.txt')}"
      }
      module "m" { source = "./m" }
      output "own" { value = data.local_file.${own}.content }
      output "module" { value = module.m.content }
    `;

    const { outputs } = await newOrchestrator().plan(config);

    expect([outputs.own.new?.value, outputs.module.new?.value]).toEqual(['root', 'module']);
  });

  it('gives every instance of the data source of the module it is written in, where the caller has one of the same name', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    for (const name of ['root-0', 'module-0', 'module-1']) await fs.writeFile(path.join(dir, `${name}.txt`), name, 'utf8');
    const files = (module: string, count: number) =>
      `data "local_file" "f" {\n  count = ${count}\n  path = "${path.join(dir, `${module}-\${count.index}.txt`)}"\n}\noutput "contents" { value = [for f in data.local_file.f : f.content] }`;
    await fs.writeFile(path.join(dir, 'm', 'main.clay'), files('module', 2), 'utf8');

    const { outputs } = await newOrchestrator().plan(`${files('root', 1)}\nmodule "m" { source = "./m" }\noutput "module" { value = module.m.contents }`);

    expect([outputs.contents.new?.value, outputs.module.new?.value]).toEqual([['root-0'], ['module-0', 'module-1']]);
  });

  it('names a data source by its address when the attribute read from it is missing', async () => {
    await fs.writeFile(path.join(dir, 'd.txt'), 'd', 'utf8');
    const config = `data "local_file" "d" { path = "${path.join(dir, 'd.txt')}" }\noutput "o" { value = data.local_file.d.nope }`;

    await expect(newOrchestrator().plan(config)).rejects.toMatchObject({
      message: 'Attribute "nope" not found on data source "data.local_file.d"',
      position: { file: 'main.clay', line: 2, column: 22 },
    });
  });

  it('refuses a type the provider makes as a resource but does not read as a data source', async () => {
    await expect(newOrchestrator().plan('data "random_string" "r" { length = 4 }')).rejects.toMatchObject({
      message: 'No provider reads data source "random_string". If its provider comes from a package, name the package in clay { providers = { ... } }',
      block: 'data "random_string" "r"',
      position: { file: 'main.clay', line: 1, column: 1 },
    });
  });
});
