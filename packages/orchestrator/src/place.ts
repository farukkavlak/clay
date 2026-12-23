import { ExpectedError, isExpected, reasonOf } from '@clay/core';
import { ConfigError, PlacedBug, Position } from '@clay/parser';

import { Context, moduleOf, WrittenContext } from './keys';

/** Without a position, the caller adds one. */
export function placed(message: string, position?: Position): Error {
  return position ? new ConfigError(message, position) : new ExpectedError(message);
}

/** In a module as written, at load or in the graph, or in an instance of one. */
export const placeOf = (block: string, address: Context | WrittenContext) => ({ block, module: moduleOf(address).toString() || undefined });

/** What is no expected error is a bug in Clay, which is told apart from a mistake in the configuration. */
export function withPlace(error: unknown, position: Position, block: string, address: Context | WrittenContext): ConfigError | PlacedBug {
  if (error instanceof PlacedBug) return error;

  const place = placeOf(block, address);

  // An existing position is more precise; only the block is added.
  if (error instanceof ConfigError) return error.block ? error : new ConfigError(error.message, error.position, place, { cause: error });

  return isExpected(error) ? new ConfigError(reasonOf(error), position, place, { cause: error }) : new PlacedBug(error, position, place);
}

/** With what it is about named first. A bug stays as it is, so it is still told apart. */
export function about(name: string, error: unknown): unknown {
  return isExpected(error) ? new ExpectedError(`${name}: ${reasonOf(error)}`, { cause: error }) : error;
}

export function tryAt<T>(position: Position, block: string, address: Context | WrittenContext, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw withPlace(error, position, block, address);
  }
}
