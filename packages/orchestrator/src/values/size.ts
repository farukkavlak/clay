import { ExactNumber, isRecord } from '@clay/provider';

const MEGABYTE = 1024 * 1024;

/** The most one value, answer or schema may be: about the characters it is in a state file, before any is escaped. */
export const MAX_SIZE = 64 * MEGABYTE;

/** About the longest text Node holds, and a state is one. */
export const STATE_SIZE = 512 * MEGABYTE;

export const megabytes = (size: number) => size / MEGABYTE;

export const LARGER = `larger than ${megabytes(MAX_SIZE)} MB`;

/** The quotes, the comma and the end of the line. */
export const AROUND = 4;

/** What each level a part is in adds to its line. */
export const INDENT = 2;

export function lengthOf(value: unknown): number {
  if (typeof value === 'string') return value.length;
  return value instanceof ExactNumber ? value.toString().length : 0;
}

/** `lines` is how many parts it has, itself among them, as each is indented further where the value is held deeper. */
interface Size {
  readonly size: number;
  readonly lines: number;
}

/** A part of so few is walked again sooner than it is remembered. */
const FEW = 32;

/** Of each larger list and record measured, since one held many times over is walked once. A value is never changed once made. */
const measured = new WeakMap<object, Size>();

const isHolder = (value: unknown): value is object => Array.isArray(value) || isRecord(value);

function measure(holder: object): Size {
  const known = measured.get(holder);
  if (known !== undefined) return known;

  let size = AROUND;
  let lines = 1;
  const add = (part: unknown) => {
    const inner = isHolder(part) ? measure(part) : undefined;
    size += inner === undefined ? AROUND + INDENT + lengthOf(part) : inner.size + INDENT * inner.lines;
    lines += inner?.lines ?? 1;
  };

  if (Array.isArray(holder)) for (const part of holder) add(part);
  else
    for (const name of Object.keys(holder)) {
      size += name.length;
      add((holder as Record<string, unknown>)[name]);
    }

  const found = { size, lines };
  if (lines > FEW) measured.set(holder, found);
  return found;
}

/** Walks no large part twice, so it ends at once on a small value that stands for a huge one. */
export const sizeOf = (value: unknown): number => (isHolder(value) ? measure(value).size : AROUND + lengthOf(value));
