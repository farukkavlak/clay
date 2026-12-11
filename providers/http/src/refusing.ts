import type { Refuse } from '@clay/http';
import type { ProviderKit } from '@clay/provider';

/** Throws the problem after how a message names the setting, as the kit's `Refusal`, which quotes the values of `quotes` alone. */
export const refusing =
  ({ Refusal }: ProviderKit, named: string, quotes: readonly string[] = []): Refuse =>
  (problem) => {
    throw new Refusal(`${named} ${problem}`, { quotes });
  };
