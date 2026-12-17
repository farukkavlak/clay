import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { failureIn, Ran } from '../helpers';

const breaks = (name: string) => `resource "command_exec" "${name}" {\n  command = "echo ${name} is broken >&2; exit 1"\n}`;

describe('apply when several actions fail together', () => {
  let dir: string;

  const apply = async (config: string): Promise<Ran> => {
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');
    return failureIn(dir, 'apply', '-y');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-all-failures-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('names every one of them', async () => {
    const { code, stderr } = await apply(`${breaks('one')}\n${breaks('two')}`);

    expect(stderr).toContain('command_exec.one:');
    expect(stderr).toContain('one is broken');
    expect(stderr).toContain('command_exec.two:');
    expect(stderr).toContain('two is broken');
    expect(stderr).toMatch(/\nApply failed: 2 errors\n$/);
    expect(code).toBe(1);
  });

  // The second command puts a directory where the journal is written, so the run cannot record it and stops.
  it('names the one that failed before what then stopped the run', async () => {
    const journal = path.join(dir, 'clay.state.json.journal');
    const { code, stderr } = await apply(`
      resource "command_exec" "fails" {
        command = "for i in $(seq 500); do [ -d ${journal} ] && break; sleep 0.01; done; exit 1"
      }
      resource "command_exec" "stops" {
        command = "rm -f ${journal} && mkdir ${journal}"
      }
    `);

    const failed = stderr.indexOf('Failed: command_exec.fails:');
    const stopped = stderr.search(/^Apply failed: .*EISDIR/m);
    expect(failed).toBeGreaterThan(-1);
    expect(stopped).toBeGreaterThan(failed);
    expect(code).toBe(1);
  });

  it('keeps the single failure line as it was', async () => {
    const { code, stderr } = await apply(breaks('only'));

    expect(stderr).toMatch(/^Apply failed: command_exec\.only: .*only is broken/s);
    expect(stderr.match(/Apply failed/g)).toHaveLength(1);
    expect(stderr).not.toContain('Failed:');
    expect(code).toBe(1);
  });
});
