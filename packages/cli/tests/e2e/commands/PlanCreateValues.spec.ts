import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput } from '../helpers';

const CONFIG = `
variable "token" {
  default   = "s3cr3t"
  sensitive = true
}

resource "local_file" "f" {
  path    = "f.txt"
  content = var.token
}

resource "random_string" "r" {
  length = 8
}
`;

const LISTED = [
  '  + random_string.r will be created',
  '      length: 8',
  '      special: false',
  '      id: (known after apply)',
  '      result: (known after apply)',
  '  + local_file.f will be created',
  '      path: "f.txt"',
  '      content: (sensitive value)',
  '      id: "f.txt"',
].join('\n');

describe('what the plan lists for a resource to create', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-create-values-'));
    await fs.writeFile(path.join(dir, 'main.clay'), CONFIG, 'utf8');
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('gives each value under its resource in a plan, and hides a sensitive one', async () => {
    const output = await clayOutput(dir, 'plan');

    expect(output).toContain(`\n${LISTED}\n`);
    expect(output).not.toContain('s3cr3t');
  });

  it('gives them before an apply runs', async () => {
    const output = await clayOutput(dir, 'apply', '--yes');

    expect(output).toContain(`\n${LISTED}\n`);
    expect(output).not.toContain('s3cr3t');
  });

  it('gives them from a saved plan', async () => {
    await clayOutput(dir, 'plan', '--out', 'saved.json');

    const output = await clayOutput(dir, 'apply', 'saved.json');

    expect(output).toContain(`\n${LISTED}\n`);
    expect(output).not.toContain('s3cr3t');
  });
});
