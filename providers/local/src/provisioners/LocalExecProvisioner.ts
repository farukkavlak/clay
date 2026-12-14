import { isUnknown, Provisioner, Refusal, Schema, types } from '@clay/provider';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';

import { directoryOf } from '../directoryOf';
import { endedBy, quoting } from '../failing';

/** Every line read from `stream`, given as it comes; resolves once the stream ends. */
function readLines(stream: Readable, output: (line: string) => void): Promise<unknown> {
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on('line', output);
  return once(lines, 'close');
}

/** `=` would split the name and NUL cut it or its value short, so either is refused. */
function checkVariable(name: string, value: unknown): void {
  const quotes = { quotes: ['environment'] };
  if (name === '' || name.includes('=') || name.includes('\0')) throw new Refusal(`local-exec "environment" cannot name a variable ${JSON.stringify(name)}`, quotes);
  if (typeof value === 'string' && value.includes('\0')) throw new Refusal(`local-exec "environment" gives ${name} a NUL character`, quotes);
}

/** Clay's own environment, with each variable given set over it; one given null is left as it is. */
function environmentOf(given: unknown): NodeJS.ProcessEnv | undefined {
  if (given === null || given === undefined) return undefined;

  const set = Object.entries(given as Record<string, string | null>).filter((entry): entry is [string, string] => entry[1] !== null);
  return { ...process.env, ...Object.fromEntries(set) };
}

/** Runs a command on the machine Clay runs on, from the root module's directory or `working_dir`. What it prints on stdout and stderr is given line by line. */
export class LocalExecProvisioner implements Provisioner {
  readonly type = 'local-exec';

  constructor(private readonly root: string) {}

  async getSchema(): Promise<Schema> {
    return {
      command: { type: types.string, required: true },
      working_dir: { type: types.string, required: false },
      environment: { type: types.map(types.string), required: false },
      // The command is not shown; what it prints still is.
      quiet: { type: types.bool, required: false },
    };
  }

  async validate(config: Record<string, unknown>): Promise<void> {
    if (config.command === '') throw new Refusal('local-exec "command" must not be empty');
    if (config.working_dir === '') throw new Refusal('local-exec "working_dir" must not be empty');

    const { environment } = config;
    if (environment === null || environment === undefined || isUnknown(environment)) return;
    for (const [name, value] of Object.entries(environment as Record<string, unknown>)) checkVariable(name, value);
  }

  async run(config: Record<string, unknown>, output: (line: string) => void): Promise<void> {
    const command = config.command as string;
    const cwd = await directoryOf({ Refusal }, 'working_dir', this.root, (config.working_dir as string | null) ?? undefined);
    if (config.quiet !== true) output(`Executing: ${JSON.stringify(command)}`);

    const [code, signal] = await quoting({ Refusal }, [], async () => {
      const child = spawn(command, { shell: true, cwd, env: environmentOf(config.environment), stdio: ['ignore', 'pipe', 'pipe'] });
      const read = Promise.all([readLines(child.stdout, output), readLines(child.stderr, output)]);
      const ended = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
      await read;
      return ended;
    });

    // Not the command, which `quiet` keeps from being shown.
    if (signal || code !== 0) throw new Refusal(endedBy(code, signal));
  }
}
