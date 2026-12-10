import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay, clayOutput, placeOf } from '../helpers';

/** A provider in plain JavaScript that imports nothing of Clay: it works only with the kit it is given. */
const PROVIDER = `(kit) => {
  const schema = { size: { type: kit.types.number, required: true }, id: { type: kit.types.string, computed: true, kept: true } };
  return {
    name: 'cloud',
    resources: ['cloud_disk'],
    dataSources: [],
    getSchema: async () => schema,
    validate: async (type, { size }) => {
      if (!kit.isUnknown(size) && !(size instanceof kit.ExactNumber)) throw new Error('size came as another number');
    },
    plan: async (type, request) => kit.planFromSchema(schema, request),
    read: async (type, prior) => prior,
    getDataSourceSchema: async () => ({}),
    validateDataSource: async () => {},
    readDataSource: async () => ({}),
    create: async (type, { config }) => ({ ...config, id: 'disk-1' }),
    update: async (type, { prior, config }) => ({ ...prior, ...config }),
    delete: async () => {},
  };
}`;
const USE = 'clay {\n  providers = { cloud = "clay-cloud" }\n}\n';
const DISK = 'resource "cloud_disk" "d" {\n  size = 5\n}\noutput "id" {\n  value = cloud_disk.d.id\n}\n';

const CJS = { main: 'index.js' };
const ESM = { type: 'module', exports: './index.js' };

const PACKAGE = '"clay-cloud"';
const NAME = 'cloud =';

/** Code that notes whether the state is locked as it runs. */
const note = (what: string) => `require('fs').appendFileSync('calls', '${what} ' + require('fs').existsSync('clay.state.json.lock') + '\\n');`;

/** The place of an error and its caret, under the line of USE that holds it. */
const caretAt = (needle: string) => {
  const { line, column } = placeOf(USE, needle);
  return `on main.clay line ${line}:\n\n  ${line}: ${USE.split('\n')[line - 1]}\n${' '.repeat(`  ${line}: `.length + column - 1)}^`;
};

describe('a provider from a package', () => {
  let dir: string;

  const write = (file: string, content: string) => fs.writeFile(path.join(dir, file), content);

  const install = async (manifest: object, code: string) => {
    const at = path.join('node_modules', 'clay-cloud');
    await fs.mkdir(path.join(dir, at), { recursive: true });
    await write(path.join(at, 'package.json'), JSON.stringify({ name: 'clay-cloud', ...manifest }));
    await write(path.join(at, 'index.js'), code);
  };

  const refusal = async (...args: string[]): Promise<string> => {
    try {
      await promisify(execFile)('node', [clay, ...args], { cwd: dir });
    } catch (error) {
      return stripVTControlCharacters((error as { stderr: string }).stderr);
    }

    throw new Error('Expected the command to fail');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-package-'));
    await write('main.clay', USE + DISK);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['CommonJS', CJS, `module.exports = ${PROVIDER};`],
    ['CommonJS compiled from TypeScript', CJS, `Object.defineProperty(exports, '__esModule', { value: true });\nexports.default = ${PROVIDER};`],
    ['ESM', ESM, `export default ${PROVIDER};`],
    ['ESM with an await at its top', ESM, `await null;\nexport default ${PROVIDER};`],
  ])('is applied and destroyed from a package in %s', async (_title, manifest, code) => {
    await install(manifest, code);
    await clayOutput(dir, 'init');

    expect(await clayOutput(dir, 'validate')).toContain('Configuration is valid.');
    expect(await clayOutput(dir, 'apply', '--yes')).toContain('id = "disk-1"');
    expect(await clayOutput(dir, 'plan')).toContain('No changes');
    expect(await clayOutput(dir, 'destroy', '--yes')).toContain('1 destroyed');
    expect(await clayOutput(dir, 'state', 'list')).toContain('No resources');
  });

  it('is applied from a saved plan, by the packages the plan was made with', async () => {
    await install(CJS, `module.exports = ${PROVIDER};`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'plan', '--out', 'saved.json');
    await write('main.clay', '');

    expect(await clayOutput(dir, 'apply', 'saved.json')).toContain('1 added');
  });

  it('is told the directory of the root module', async () => {
    await install(CJS, `module.exports = ${PROVIDER.replace('(kit) =>', '(kit, place) =>').replace("id: 'disk-1'", 'id: place.root')};`);
    await clayOutput(dir, 'init');

    expect(await clayOutput(dir, 'apply', '--yes')).toContain(`id = ${JSON.stringify(await fs.realpath(dir))}`);
  });

  it('is found in a directory above, as npm installs for a workspace', async () => {
    await install(CJS, `module.exports = ${PROVIDER};`);
    const inner = path.join(dir, 'inner');
    await fs.mkdir(inner);
    await write('inner/main.clay', USE + DISK);

    expect(await clayOutput(inner, 'validate')).toContain('Configuration is valid.');
  });

  it('is not loaded by a command that asks no provider', async () => {
    await clayOutput(dir, 'init');

    expect(await clayOutput(dir, 'state', 'list')).toContain('No resources');
  });

  it('is named by a destroy that finds no configuration, which destroys nothing', async () => {
    await install(CJS, `module.exports = ${PROVIDER};`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    await fs.rm(path.join(dir, 'main.clay'));

    expect(await refusal('destroy', '--yes')).toContain(
      'cloud_disk.d: No provider handles "cloud_disk". If its provider comes from a package, name the package in clay { providers = { ... } }'
    );
    expect(await clayOutput(dir, 'state', 'list')).toBe('cloud_disk.d\n');
  });

  it.each([
    ['plan', ['plan']],
    ['apply', ['apply', '--yes']],
    ['destroy', ['destroy', '--yes']],
    ['apply of a saved plan', ['apply', 'saved.json']],
  ])('is loaded and first made before %s takes the lock', async (_title, args) => {
    await install(CJS, `${note('load')}\nmodule.exports = (kit) => { ${note('make')} return (${PROVIDER})(kit); };`);
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'plan', '--out', 'saved.json');
    await fs.rm(path.join(dir, 'calls'));

    await clayOutput(dir, ...args);

    const calls = await fs.readFile(path.join(dir, 'calls'), 'utf8');
    expect(calls.split('\n').slice(0, 2)).toEqual(['load false', 'make false']);
  });

  it.each([
    ['plan', ['plan'], 'plan:', 'Planning failed'],
    ['create', ['apply', '--yes'], 'create:', 'Apply failed'],
  ])('fails a run whose %s never ends, and leaves no lock', async (_title, args, method, failed) => {
    await install(CJS, `module.exports = (kit) => ({ ...(${PROVIDER})(kit), ${method} () => new Promise(() => {}) });`);
    await clayOutput(dir, 'init');

    expect(await refusal(...args)).toContain(`${failed}: a call never ended, and nothing is left to run`);
    await expect(fs.access(path.join(dir, 'clay.state.json.lock'))).rejects.toThrow('ENOENT');
  });

  it('fails a validate that never ends', async () => {
    await install(CJS, `module.exports = (kit) => ({ ...(${PROVIDER})(kit), validate: () => new Promise(() => {}) });`);

    expect(await refusal('validate')).toContain('Validation failed: a call never ended, and nothing is left to run');
  });

  it.each([['plan'], ['apply'], ['destroy'], ['validate']])('stops %s when it is not installed, and leaves no lock', async (command) => {
    await clayOutput(dir, 'init');

    const printed = await refusal(command);

    expect(printed).toContain('package "clay-cloud" is not installed: run npm install clay-cloud');
    expect(printed).toContain(caretAt(PACKAGE));
    await expect(fs.access(path.join(dir, 'clay.state.json.lock'))).rejects.toThrow('ENOENT');
  });

  it.each([
    ['has no file to load', { main: 'gone.js', exports: './gone.js' }, '', 'package "clay-cloud" cannot be loaded: Cannot find module', PACKAGE],
    [
      'exports nothing without import',
      { exports: { import: './index.js' } },
      '',
      'package "clay-cloud" has no entry Clay can load, since its exports give none under "default" or "require"',
      PACKAGE,
    ],
    ['lacks a package of its own', CJS, 'require("not-there");', `package "clay-cloud" failed to load: Cannot find module 'not-there'`, PACKAGE],
    ['never finishes loading', ESM, 'await new Promise(() => {});', 'package "clay-cloud" failed to load: a call never ended, and nothing is left to run', PACKAGE],
    ['has a default that throws as it is read', ESM, 'export default { get default() { throw "no luck"; } };', 'package "clay-cloud" failed to load: no luck', PACKAGE],
    ['loads as nothing', ESM, 'export const then = (give) => give(null);', 'package "clay-cloud" has no function as its default export', PACKAGE],
    ['throws what is no text', CJS, 'throw Object.create(null);', 'package "clay-cloud" failed to load: [Object: null prototype] {}', PACKAGE],
    ['makes a provider that throws as it is read', CJS, 'module.exports = () => ({ get name() { throw "no luck"; } });', 'package "clay-cloud": no luck', NAME],
    ['throws as it loads', ESM, 'throw new Error("no luck");', 'package "clay-cloud" failed to load: no luck', PACKAGE],
    ['has no default export', ESM, 'export const other = 1;', 'package "clay-cloud" has no function as its default export, so it gives no provider', PACKAGE],
    ['gives an object', CJS, 'module.exports = { name: "cloud" };', 'package "clay-cloud" has no function as its default export, so it gives no provider', PACKAGE],
    ['throws as it makes its provider', CJS, 'module.exports = () => { throw "no luck"; };', 'package "clay-cloud" failed to make its provider: no luck', PACKAGE],
    ['makes no provider', CJS, 'module.exports = () => ({ name: "cloud" });', 'package "clay-cloud": A provider has no list of type names in "resources"', NAME],
    ['makes a provider of another name', CJS, `module.exports = ${PROVIDER.replace("'cloud'", "'sky'")};`, 'package "clay-cloud": The provider is named "sky", not "cloud"', NAME],
    [
      'makes a type another provider makes',
      CJS,
      `module.exports = ${PROVIDER.replace('cloud_disk', 'local_file')};`,
      'package "clay-cloud": Provider for resource type "local_file" already registered',
      NAME,
    ],
  ])('is refused when its package %s', async (_title, manifest, code, message, needle) => {
    await install(manifest, code);

    const printed = await refusal('validate');

    expect(printed).toContain(message);
    expect(printed).toContain(caretAt(needle));
  });

  it('is refused when it makes a provider for a run that is not the one registered', async () => {
    const other = PROVIDER.replace("resources: ['cloud_disk']", "resources: ['cloud_net']");
    await install(CJS, `let made = 0;\nmodule.exports = (kit) => (++made === 1 ? (${PROVIDER})(kit) : (${other})(kit));`);

    const printed = await refusal('plan');

    expect(printed).toContain(
      'Planning failed: The provider "cloud" made for a run has other type names in "resources" than when it was registered, which is a bug in the provider'
    );
  });

  it('is not taken for the provider that is part of Clay', async () => {
    await write('main.clay', 'clay {\n  providers = { local = "clay-cloud" }\n}\n');

    const printed = await refusal('validate');

    expect(printed).toContain('provider "local" is part of Clay, so it comes from no package');
    expect(printed).toContain('on main.clay line 2');
  });

  it('is refused in a module, where it is written', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await write('m/main.clay', USE);
    await write('main.clay', 'module "m" {\n  source = "./m"\n}\n');

    const printed = await refusal('validate');

    expect(printed).toContain(`module "m" names provider packages, which only the root configuration can: a module uses its caller's providers`);
    expect(printed).toContain('on m/main.clay line 2');
  });
});
