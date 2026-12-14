import type { ProviderKit } from '@clay/provider';

/** Throws when state has lost the id, since nothing else finds the resource. */
export function idOf({ Refusal }: ProviderKit, prior: Record<string, unknown>): string {
  if (typeof prior.id !== 'string') throw new Refusal('the resource holds no id to find it by');

  return prior.id;
}
