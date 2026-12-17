import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput } from '../helpers';

const file = (content: string) => `resource "local_file" "f" {\n  path = "f.txt"\n  ${content}\n}\n`;

describe('what the plan lists for a resource to update', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-update-values-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('gives a value taken out as removed and one it had none of as none', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), file('content = "hi"'));
    await clayOutput(dir, 'init');
    await clayOutput(dir, 'apply', '--yes');
    await fs.writeFile(path.join(dir, 'main.clay'), file('content_base64 = "aGk="'));

    const planned = await clayOutput(dir, 'plan');

    expect(planned).toContain(
      'Clay will perform the following actions:\n\n  ~ local_file.f will be updated\n      content: "hi" -> (removed)\n      content_base64: (none) -> "aGk="\n'
    );
  });
});
