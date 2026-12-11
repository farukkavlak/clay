import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay, clayOutput } from '../helpers';

/** A path known only once the resource is made, at apply. */
const LATE = 'resource "null_resource" "n" {}\noutput "late" { value = file(null_resource.n.id == "" ? "none" : "late.pem") }\n';

describe('file()', () => {
  let dir: string;

  const write = async (file: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), content, 'utf8');
  };

  const stderrOf = async (...args: string[]): Promise<string> => {
    try {
      await promisify(execFile)('node', [clay, ...args], { cwd: dir });
    } catch (error) {
      return stripVTControlCharacters((error as { stderr: string }).stderr);
    }

    throw new Error('Expected the command to fail');
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-file-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('reads a file from the root, and one beside a module through path.module', async () => {
    await write('certs/ca.pem', 'root');
    await write('m/x.txt', 'inner');
    await write('m/main.clay', 'output "text" { value = file("${path.module}/x.txt") }\n');
    await write('main.clay', 'module "m" { source = "./m" }\noutput "ca" { value = file("./certs/ca.pem") }\noutput "inner" { value = module.m.text }\n');
    await clayOutput(dir, 'init');

    expect(await clayOutput(dir, 'apply', '--yes')).toContain('ca = "root"\n  inner = "inner"');
  });

  it('is applied from a saved plan as the plan read it, though the file changed since', async () => {
    await write('ca.pem', 'planned');
    await write('main.clay', 'output "ca" { value = file("ca.pem") }\n');
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'plan', '--out', 'p.plan');
    await write('ca.pem', 'changed');

    expect(await clayOutput(dir, 'apply', 'p.plan')).toContain('ca = "planned"');
  });

  it.each([
    ['a saved plan', ['plan', '--out', 'p.plan'], ['apply', 'p.plan']],
    ['apply', [], ['apply', '--yes']],
  ])('reads at apply from %s a file whose path the plan did not know', async (_title, plan, apply) => {
    await write('late.pem', 'late');
    await write('main.clay', LATE);
    await clayOutput(dir, 'init');
    if (plan.length > 0) await clayOutput(dir, ...plan);

    expect(await clayOutput(dir, ...apply)).toContain('late = "late"');
  });

  it('refuses a file there is none of, at the call', async () => {
    await write('main.clay', 'output "ca" {\n  value = file("missing.pem")\n}\n');
    await clayOutput(dir, 'init');

    const stderr = await stderrOf('plan');

    expect(stderr).toContain('file cannot read "missing.pem": there is no such file');
    expect(stderr).toContain('on main.clay line 2, in output "ca"');
  });
});
