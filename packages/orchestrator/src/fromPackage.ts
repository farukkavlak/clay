import { didYouMean } from '@clay/core';

/** What to do about a type or a provider Clay does not know. */
export const FROM_PACKAGE = 'If its provider comes from a package, name the package in clay { providers = { ... } }';

/** After a message about a type or a provider Clay does not know: the one of `names` it may mean, and where else it may come from. */
export function notKnown(given: string, names: Iterable<string>): string {
  return `${didYouMean(given, names) || '.'} ${FROM_PACKAGE}`;
}
