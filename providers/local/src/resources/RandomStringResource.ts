import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';
import crypto from 'node:crypto';

const LENGTH_REQUIRED = 'random_string requires "length" attribute (number > 0)';

/** Numbers arrive exact; a length must be a safe whole number. */
function lengthOf({ ExactNumber }: ProviderKit, inputs: Record<string, unknown>): number {
  const { length } = inputs;
  if (!(length instanceof ExactNumber)) throw new Error(LENGTH_REQUIRED);

  const value = length.toSafeInteger('random_string "length"');
  if (value <= 0) throw new Error(LENGTH_REQUIRED);

  return value;
}

export class RandomStringResource implements ResourceHandler {
  constructor(private readonly kit: ProviderKit) {}

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      length: { type: types.number, required: true, forceNew: true },
      special: { type: types.bool, forceNew: true, default: false },
      id: { type: types.string, computed: true, kept: true },
      result: { type: types.string, computed: true, kept: true },
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    if (!this.kit.isUnknown(inputs.length)) lengthOf(this.kit, inputs);
  }

  async plan(request: PlanRequest): Promise<PlannedChange> {
    return this.kit.planFromSchema(await this.getSchema(), request);
  }

  // It exists only in state, so it is as applied.
  async read(prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return prior;
  }

  async create({ planned }: CreateRequest): Promise<Record<string, unknown>> {
    const length = lengthOf(this.kit, planned);
    const useSpecial = planned.special === true;

    const alphanumeric = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const special = '!@#$%^&*()_+-=[]{}|;:,.<>?';

    let chars = alphanumeric;
    if (useSpecial) chars += special;

    let result = '';
    const array = new Uint32Array(length);
    crypto.getRandomValues(array);

    for (let i = 0; i < length; i++) result += chars[array[i] % chars.length];

    return { ...planned, id: result, result };
  }

  // `result` is kept, so the plan already holds it.
  async update({ planned }: UpdateRequest): Promise<Record<string, unknown>> {
    return planned;
  }

  async delete(_prior: Record<string, unknown>): Promise<void> {}
}
