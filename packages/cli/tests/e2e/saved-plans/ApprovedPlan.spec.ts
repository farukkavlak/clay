import { emptyState } from '@clay/core';
import { kit } from '@clay/provider';
import { localProvider } from '@clay/provider-local';
import { newLockInfo } from '@clay/state';
import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clay, orchestratorIn, Ran } from '../helpers';
import { start } from '../start';

const QUESTION = 'Do you want to perform these actions?';

const counted = (count: number) => `
  resource "local_file" "f" {
    count = ${count}
    path = "\${path.module}/f\${count.index}.txt"
    content = "x"
  }
  output "n" { value = ${count} }
`;

describe('the plan apply showed', () => {
  let dir: string;
  let asking: ChildProcess | undefined;

  const fileConfig = (content: string) => `
    resource "local_file" "a" {
      path = "${path.join(dir, 'a.txt')}"
      content = "${content}"
    }
  `;

  const applyElsewhere = async (config: string) => {
    const engine = orchestratorIn(dir, localProvider(kit, { root: dir }));
    for await (const event of start(engine, config)) if (event.type === 'failed') throw event.error;
  };

  /** An apply that is answered yes once `meanwhile` is done, which starts when the question is asked. */
  const applyAnsweredAfter = async (meanwhile: () => Promise<void>): Promise<Ran> => {
    const child = spawn('node', [clay, 'apply'], { cwd: dir });
    asking = child;
    const ran: Ran = { code: -1, stdout: '', stderr: '' };
    const ended = once(child, 'close').then(([code]) => (ran.code = code as number));
    child.stderr.on('data', (chunk: Buffer) => (ran.stderr += stripVTControlCharacters(chunk.toString())));
    const asked = new Promise<void>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => {
        ran.stdout += stripVTControlCharacters(chunk.toString());
        if (ran.stdout.includes(QUESTION)) resolve();
      });
    });

    await Promise.race([asked, ended]);
    if (ran.code !== -1) throw new Error(`apply ended before it asked: ${ran.stderr}`);

    await meanwhile();
    child.stdin.end('yes\n');
    await ended;
    return ran;
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-approved-'));
  });

  afterEach(async () => {
    asking?.kill('SIGKILL');
    asking = undefined;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('refuses another run while the question is open, and applies what it showed', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), fileConfig('mine'), 'utf8');
    let refused: unknown;

    const { code } = await applyAnsweredAfter(async () => {
      refused = await applyElsewhere(fileConfig('theirs')).catch((error: unknown) => error);
    });

    expect(code).toBe(0);
    expect((refused as Error).message).toContain('State is locked by apply');
    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('mine');
  });

  it('keeps the error that stopped the run beside an unlock that fails too', async () => {
    await fs.writeFile(path.join(dir, 'main.clay'), fileConfig('mine'), 'utf8');
    // Written by hand, past the lock: the state moves on and another lock takes the place of this run's.
    const { code, stderr } = await applyAnsweredAfter(async () => {
      await fs.writeFile(path.join(dir, 'clay.state.json'), JSON.stringify({ ...emptyState(), lineage: 'lineage', serial: 5 }), 'utf8');
      await fs.writeFile(path.join(dir, 'clay.state.json.lock'), JSON.stringify(newLockInfo('state rm')), 'utf8');
    });

    expect(code).toBe(1);
    expect(stderr).toContain('The state has changed since the plan was made. Plan again.');
    expect(stderr).toContain('holds a lock this run did not take');
  });

  it('runs the module files it planned when one changes while the question is open', async () => {
    await fs.mkdir(path.join(dir, 'm'));
    await fs.writeFile(path.join(dir, 'main.clay'), 'module "m" { source = "./m" }\noutput "n" { value = module.m.n }', 'utf8');
    await fs.writeFile(path.join(dir, 'm/main.clay'), counted(2), 'utf8');

    const { code } = await applyAnsweredAfter(async () => {
      await fs.writeFile(path.join(dir, 'm/main.clay'), counted(3), 'utf8');
    });

    expect(code).toBe(0);
    const state = JSON.parse(await fs.readFile(path.join(dir, 'clay.state.json'), 'utf8')) as { outputs: { n: { value: number } } };
    expect(state.outputs.n.value).toBe(2);
  });

  // What the command prints is not known at plan, so it fails to be a number only once the run resolves the output.
  it('shows the line it planned when a run error points into a file changed while the question is open', async () => {
    const config = 'resource "command_exec" "c" { command = "printf b" }\noutput "x" { value = command_exec.c.stdout * 2 }';
    await fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8');

    const { code, stderr } = await applyAnsweredAfter(async () => {
      await fs.writeFile(path.join(dir, 'main.clay'), `resource "null_resource" "m" {}\n${config}`, 'utf8');
    });

    expect(code).toBe(1);
    expect(stderr).toContain('\n  2: output "x" { value = command_exec.c.stdout * 2 }');
  });
});
