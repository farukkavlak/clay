import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

import { checkDirectory } from '../checkDirectory';

const execAsync = promisify(exec);

async function run(planned: Record<string, unknown>): Promise<string> {
  const cwd = (planned.cwd as string | null) ?? undefined;
  if (cwd !== undefined) await checkDirectory('cwd', cwd);
  const { stdout } = await execAsync(planned.command as string, { cwd });
  return stdout;
}

export class CommandExecResource implements ResourceHandler {
  constructor(private readonly kit: ProviderKit) {}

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
    if (inputs.command === '') throw new Error('command_exec "command" must not be empty');
    if (inputs.cwd === '') throw new Error('command_exec "cwd" must not be empty');
  }

  async plan(request: PlanRequest): Promise<PlannedChange> {
    return this.kit.planFromSchema(await this.getSchema(), request);
  }

  // It exists only in state, so it is as applied.
  async read(prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return prior;
  }

  async create({ planned }: CreateRequest): Promise<Record<string, unknown>> {
    return { ...planned, id: crypto.randomUUID(), stdout: await run(planned) };
  }

  async update({ planned }: UpdateRequest): Promise<Record<string, unknown>> {
    return { ...planned, stdout: await run(planned) };
  }

  async delete(_prior: Record<string, unknown>): Promise<void> {}
}
