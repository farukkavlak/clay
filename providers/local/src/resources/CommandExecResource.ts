import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';
import { exec, ExecException } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

import { directoryOf } from '../directoryOf';
import { endedBy, quoting } from '../failing';
import { textOf } from '../textOf';

const execAsync = promisify(exec);

/** The command ran and did not end well; `exec` says so in an error that holds the command. */
const isFailedRun = (error: unknown): error is ExecException => error instanceof Error && 'cmd' in error;

/** Node quotes the command and what it printed on stderr, which may hold any part of it. With no code or signal it says only why it stopped it. */
function failedRun({ Refusal }: ProviderKit, error: ExecException): Error {
  const { message, code, signal } = error;
  if (typeof code !== 'number' && !signal) return new Refusal(message, { cause: error });

  return new Refusal(message, { quotes: ['command', 'cwd'], shorter: new Refusal(endedBy(code ?? null, signal ?? null)), cause: error });
}

async function run(kit: ProviderKit, planned: Record<string, unknown>, root: string): Promise<string | null> {
  const cwd = await directoryOf(kit, 'cwd', root, (planned.cwd as string | null) ?? undefined);
  try {
    const { stdout } = await quoting(kit, [], () => execAsync(planned.command as string, { cwd, encoding: 'buffer' }));
    return textOf(stdout);
  } catch (error) {
    if (isFailedRun(error)) throw failedRun(kit, error);

    throw error;
  }
}

export class CommandExecResource implements ResourceHandler {
  constructor(
    private readonly kit: ProviderKit,
    private readonly root: string
  ) {}

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      id: { type: types.string, computed: true, kept: true },
      command: { type: types.string, required: true, forceNew: false },
      cwd: { type: types.string, required: false, forceNew: false },
      stdout: { type: types.string, computed: true, sensitiveWith: ['command', 'cwd'] },
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    const { Refusal } = this.kit;
    if (inputs.command === '') throw new Refusal('command_exec "command" must not be empty');
    if (inputs.cwd === '') throw new Refusal('command_exec "cwd" must not be empty');
  }

  async plan(request: PlanRequest): Promise<PlannedChange> {
    return this.kit.planFromSchema(await this.getSchema(), request);
  }

  // It exists only in state, so it is as applied.
  async read(prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return prior;
  }

  async create({ planned }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...planned, id: crypto.randomUUID(), stdout: await run(this.kit, planned, this.root) };
  }

  async update({ planned }: UpdateRequest): Promise<Record<string, unknown>> {
    return { ...planned, stdout: await run(this.kit, planned, this.root) };
  }

  async delete(_prior: Record<string, unknown>): Promise<void> {}
}
