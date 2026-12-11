import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';
import crypto from 'node:crypto';

const LENGTH_REQUIRED = 'random_string requires "length" attribute (number > 0)';

const ALPHANUMERIC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SPECIAL = '!@#$%^&*()_+-=[]{}|;:,.<>?';

/** Numbers arrive exact; a length must be a safe whole number. */
function lengthOf({ ExactNumber, Refusal }: ProviderKit, inputs: Record<string, unknown>): number {
  const { length } = inputs;
  if (!(length instanceof ExactNumber)) throw new Refusal(LENGTH_REQUIRED);

  const value = length.toSafeInteger('random_string "length"');
  if (value <= 0) throw new Refusal(LENGTH_REQUIRED);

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
    const chars = planned.special === true ? ALPHANUMERIC + SPECIAL : ALPHANUMERIC;
    // A remainder would favour the first characters, as 2^32 is no multiple of the alphabet's size.
    const result = Array.from({ length: lengthOf(this.kit, planned) }, () => chars[crypto.randomInt(chars.length)]).join('');

    return { ...planned, id: result, result };
  }

  // `result` is kept, so the plan already holds it.
  async update({ planned }: UpdateRequest): Promise<Record<string, unknown>> {
    return planned;
  }

  async delete(_prior: Record<string, unknown>): Promise<void> {}
}
