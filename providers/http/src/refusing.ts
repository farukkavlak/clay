import type { Refuse } from '@clay/http';

/** Throws the problem after how a message names the setting. */
export const refusing =
  (named: string): Refuse =>
  (problem) => {
    throw new Error(`${named} ${problem}`);
  };
