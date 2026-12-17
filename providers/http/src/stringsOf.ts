/** A value set to null is left out. */
export const stringsOf = (set: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(set).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
