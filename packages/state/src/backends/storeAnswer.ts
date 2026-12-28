import { askOutsideNow } from '@clay/core';
import { ListedText, Raced, StoredText } from '@clay/provider';

export const isObject = (answer: unknown): answer is Record<string, unknown> => typeof answer === 'object' && answer !== null;

/** The answer to read parts of; one that is no object has none. */
export const objectOr = (answer: unknown): Record<string, unknown> => (isObject(answer) ? answer : {});

// Each part of an answer is read once, as that runs the store's code, into an object of Clay's own, which is then checked, so what is used is
// what was checked. Undefined where the store may not answer so; what reading it throws is an OutsideError.

export function storedIn(answer: unknown): StoredText | undefined {
  const { bytes, version } = askOutsideNow(() => {
    const given = objectOr(answer);
    const held = given.bytes;
    return { bytes: held instanceof Uint8Array ? Buffer.from(held) : undefined, version: given.version };
  });

  return bytes !== undefined && typeof version === 'string' && version !== '' ? { bytes, version } : undefined;
}

export function racedIn(answer: unknown): Raced | undefined {
  const raced = askOutsideNow(() => {
    const given = objectOr(answer).raced;
    return given instanceof Error ? given : undefined;
  });

  return raced && { raced };
}

const isListed = (listed: { key: unknown; size: unknown }, prefix: string): listed is ListedText =>
  typeof listed.key === 'string' && listed.key.startsWith(prefix) && (listed.size === undefined || typeof listed.size === 'number');

/** One turn of a listing: a page, or its end. */
export function turnIn(answer: unknown, prefix: string): { page: readonly ListedText[] } | 'done' | undefined {
  const { done, page } = askOutsideNow(() => {
    const turn = objectOr(answer);
    if (turn.done === true) return { done: true };

    const { value } = turn;
    const copyOf = (listed: unknown) => {
      const { key, size } = objectOr(listed);
      return { key, size };
    };
    return { done: false, page: Array.isArray(value) ? Array.from(value as unknown[], copyOf) : undefined };
  });
  if (done) return 'done';

  return page?.every((listed) => isListed(listed, prefix)) ? { page } : undefined;
}
