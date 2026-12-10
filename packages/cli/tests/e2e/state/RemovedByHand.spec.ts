import { changedOutside } from '@clay/planner';
import { kit } from '@clay/provider';
import { LocalProvider } from '@clay/provider-local';
import { LocalBackend } from '@clay/state';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { orchestratorIn } from '../helpers';
import { start } from '../start';

describe('a file removed by hand', () => {
  let dir: string;

  const engine = () => orchestratorIn(dir, new LocalProvider(kit, { root: dir }));
  const run = async (config: string) => {
    for await (const event of start(engine(), config)) if (event.type === 'failed') throw event.error;
  };

  /** A file in a folder that was then made a file, so the path runs through a file. */
  const inFolder = () => path.join(dir, 'd', 'a.txt');
  const inFolderConfig = () => `resource "local_file" "a" { path = "${inFolder()}" content = "hi" }`;
  const folderMadeAFile = async () => {
    await fs.rm(path.join(dir, 'd'), { recursive: true, force: true });
    await fs.writeFile(path.join(dir, 'd'), 'not a folder');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-removed-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is destroyed without a fuss once the configuration drops it', async () => {
    const file = path.join(dir, 'a.txt');
    await run(`resource "local_file" "a" { path = "${file}" content = "hi" }`);
    await fs.rm(file);

    await run('');

    const state = await new LocalBackend(dir).read();
    expect(state.resources).toEqual({});
  });

  it('is read as gone where its folder was made a file, so the plan says it was deleted outside Clay', async () => {
    await run(inFolderConfig());
    await folderMadeAFile();

    expect(changedOutside(await engine().plan(inFolderConfig()))).toEqual([{ address: 'local_file.a' }]);
  });

  it('is destroyed without a fuss where its folder was made a file and the plan did not read it back', async () => {
    await run(inFolderConfig());
    await folderMadeAFile();

    const runner = engine();
    for await (const event of runner.runPlan(await runner.plan('', { refresh: false }), '')) if (event.type === 'failed') throw event.error;

    const state = await new LocalBackend(dir).read();
    expect(state.resources).toEqual({});
  });

  it('is no file a data source can read where its folder was made a file', async () => {
    await folderMadeAFile();

    await expect(engine().plan(`data "local_file" "r" { path = "${inFolder()}" }`)).rejects.toThrow(`local_file cannot read "${inFolder()}": there is no such file`);
  });
});
