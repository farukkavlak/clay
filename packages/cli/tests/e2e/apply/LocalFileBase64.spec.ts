import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn, placeOf } from '../helpers';
import { start } from '../start';

/** No UTF-8 text: `\xff` starts no character. */
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);

const copy =
  'data "local_file" "logo" { path = "logo.png" }\nresource "local_file" "copy" {\n  path           = "copy.png"\n  content_base64 = data.local_file.logo.content_base64\n}\n';

/** A local_file whose content is set as `content` says. */
const text = (content: string) => `resource "local_file" "copy" {\n  path = "copy.png"\n  ${content}\n}\n`;

describe('a local_file written from base64', () => {
  let dir: string;

  const newOrchestrator = () => orchestratorIn(dir);

  const apply = async (config: string) => {
    for await (const event of start(newOrchestrator(), config)) if (event.type === 'failed') throw event.error;
  };

  const actionsOf = async (config: string) => {
    const plan = await newOrchestrator().plan(config);
    return plan.actions.map((action) => action.type);
  };

  const written = () => fs.readFile(path.join(dir, 'copy.png'));

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-file-base64-'));
    await fs.writeFile(path.join(dir, 'logo.png'), BINARY);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('copies a binary file byte for byte, and plans nothing after', async () => {
    await apply(copy);

    expect(await written()).toEqual(BINARY);
    expect(await actionsOf(copy)).toEqual(['NO_OP']);
  });

  it('writes the bytes again where the file was changed by hand', async () => {
    await apply(copy);
    await fs.writeFile(path.join(dir, 'copy.png'), 'changed', 'utf8');

    expect(await actionsOf(copy)).toEqual(['UPDATE']);
    await apply(copy);
    expect(await written()).toEqual(BINARY);
  });

  it('writes the same file in place when its text is given in base64 instead', async () => {
    await apply(text('content = "hi"'));

    expect(await actionsOf(text('content_base64 = "aGk="'))).toEqual(['UPDATE']);
    await apply(text('content_base64 = "aGk="'));
    expect(await actionsOf(text('content_base64 = "aGk="'))).toEqual(['NO_OP']);
    expect(await fs.readFile(path.join(dir, 'copy.png'), 'utf8')).toBe('hi');
  });

  it('reads the file back as text once the block gives text again', async () => {
    await apply(text('content_base64 = "aGk="'));

    expect(await actionsOf(text('content = "hi"'))).toEqual(['UPDATE']);
    await apply(text('content = "hi"'));
    expect(await actionsOf(text('content = "hi"'))).toEqual(['NO_OP']);
  });

  it('imports a binary file for a block that writes base64, and plans nothing after', async () => {
    await fs.copyFile(path.join(dir, 'logo.png'), path.join(dir, 'copy.png'));
    const config = `import {\n  to = local_file.copy\n  id = "copy.png"\n}\n${copy}`;

    expect(await actionsOf(config)).toEqual(['NO_OP']);
  });

  it('refuses text and base64 both, at the one written second', async () => {
    const config = 'resource "local_file" "copy" {\n  path           = "copy.png"\n  content        = "hi"\n  content_base64 = "aGk="\n}\n';

    await expect(newOrchestrator().plan(config)).rejects.toMatchObject({
      message: 'local_file takes only one of "content" and "content_base64"',
      position: { file: 'main.clay', ...placeOf(config, 'content_base64 =') },
    });
  });

  it('refuses base64 not in the form a read gives it back', async () => {
    const config = 'resource "local_file" "copy" {\n  path           = "copy.png"\n  content_base64 = "aGk"\n}\n';

    await expect(newOrchestrator().plan(config)).rejects.toThrow(
      'local_file "content_base64" is not base64 as Clay gives it: the letters A-Z, a-z, the digits, + and /, and = to pad it to a multiple of four'
    );
  });
});
