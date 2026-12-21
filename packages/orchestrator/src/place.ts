import { Module, reasonOf } from '@clay/core';
import { ConfigError, Position } from '@clay/parser';

import { Context, moduleOf } from './keys';

/** Without a position, the caller adds one. */
export function placed(message: string, position?: Position): Error {
  return position ? new ConfigError(message, position) : new Error(message);
}

/** In a module as written, at load or in the graph, or in an instance of one. */
export const placeOf = (block: string, address: Context | Module) => ({ block, module: (address instanceof Module ? address : moduleOf(address)).toString() || undefined });

export function withPlace(error: unknown, position: Position, block: string, address: Context | Module): ConfigError {
  const place = placeOf(block, address);

  // An existing position is more precise; only the block is added.
  if (error instanceof ConfigError) return error.block ? error : new ConfigError(error.message, error.position, place, { cause: error });

  return new ConfigError(reasonOf(error), position, place, { cause: error });
}

export function tryAt<T>(position: Position, block: string, address: Context | Module, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw withPlace(error, position, block, address);
  }
}
