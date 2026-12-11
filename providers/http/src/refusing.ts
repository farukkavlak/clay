import type { Refuse } from '@clay/http';
import type { ProviderKit } from '@clay/provider';

/** Throws the problem after how a message names the setting. */
export const refusing =
  (named: string): Refuse =>
  (problem) => {
    throw new Error(`${named} ${problem}`);
  };

/** As `refusing`, for a problem that names settings and no value, so Clay shows it beside a sensitive one. */
export const refusingPlainly =
  ({ NamesNoValue }: ProviderKit, named: string): Refuse =>
  (problem) => {
    throw new NamesNoValue(`${named} ${problem}`);
  };
