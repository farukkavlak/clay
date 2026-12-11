import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

import { directoryOf } from '../directoryOf';

const execAsync = promisify(exec);

async function run(planned: Record<string, unknown>, root: string): Promise<string> {
  const cwd = await directoryOf('cwd', root, (planned.cwd as string | null) ?? undefined);
  const { stdout } = await execAsync(planned.command as string, { cwd });
  return stdout;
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
    return { ...planned, id: crypto.randomUUID(), stdout: await run(planned, this.root) };
  }

  async update({ planned }: UpdateRequest): Promise<Record<string, unknown>> {
    return { ...planned, stdout: await run(planned, this.root) };
  }

  async delete(_prior: Record<string, unknown>): Promise<void> {}
}
