import { ExpectedError, reasonOf } from '@clay/core';

import { Position } from './Position';

interface Place {
  /** As the config spells it: `resource "local_file" "a"`. */
  block?: string;
  /** `module.a`; absent at the root. */
  module?: string;
}

export class ConfigError extends ExpectedError {
  readonly block?: string;
  readonly module?: string;

  constructor(
    message: string,
    readonly position: Position,
    place: Place = {},
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ConfigError';
    this.block = place.block;
    this.module = place.module;
  }
}

/** A bug in Clay, with what it was working on when it came up, which need not be at fault. */
export class PlacedBug extends Error {
  readonly block?: string;
  readonly module?: string;

  constructor(
    readonly bug: unknown,
    readonly position: Position,
    place: Place = {}
  ) {
    super(reasonOf(bug), { cause: bug });
    this.name = 'PlacedBug';
    this.block = place.block;
    this.module = place.module;
  }
}
