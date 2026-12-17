import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clayOutput } from '../helpers';

const config = (value: string) => `output "plain" { value = "x" }\noutput "__proto__" { value = "${value}" }`;

describe('an output named after something every object has', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-inherited-output-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is shown as an addition, not as a change from a value nobody wrote', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), 'output "constructor" { value = "hello" }', 'utf8');

    expect(await clayOutput(dir, 'plan')).toContain('+ constructor = "hello"');
  });

  describe('named __proto__', () => {
    it('is planned, applied, kept in state and printed as any other', async () => {
      await fs.writeFile(path.join(dir, 'main.clay'), config('first'), 'utf8');

      const planned = await clayOutput(dir, 'plan');
      const applied = await clayOutput(dir, 'apply', '--yes');
      const read = await clayOutput(dir, 'output');
      const state = JSON.parse(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')) as { outputs: Record<string, { value: unknown }> };

      expect(planned).toContain('+ __proto__ = "first"');
      expect(applied).toContain('Outputs:\n  plain = "x"\n  __proto__ = "first"');
      expect(read).toContain('__proto__ = "first"');
      expect(Object.keys(state.outputs)).toEqual(['plain', '__proto__']);
    });

    it('is changed from a plan saved to a file', async () => {
      await fs.writeFile(path.join(dir, 'main.clay'), config('first'), 'utf8');
      await clayOutput(dir, 'apply', '--yes');
      await fs.writeFile(path.join(dir, 'main.clay'), config('second'), 'utf8');

      const planned = await clayOutput(dir, 'plan', '--out', 'tfplan.json');
      await clayOutput(dir, 'apply', 'tfplan.json');

      expect(planned).toContain('~ __proto__ = "first" -> "second"');
      expect(await clayOutput(dir, 'output')).toContain('__proto__ = "second"');
    });
  });

  it('named __proto__ is no change when it stays, and is taken away when it goes', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), config('first'), 'utf8');
    await clayOutput(dir, 'apply', '--yes');

    const same = await clayOutput(dir, 'plan');
    await fs.writeFile(path.join(dir, 'main.clay'), 'output "plain" { value = "x" }', 'utf8');
    const gone = await clayOutput(dir, 'plan');

    expect(same).toContain('No changes');
    expect(gone).toContain('Changes to outputs:\n\n  - __proto__\n');
  });
});
