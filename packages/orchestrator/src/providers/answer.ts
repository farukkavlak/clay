import { ExactNumber, isRecord, MAX_NESTING } from '@clay/provider';
import { askOutsideNow, ExpectedError, OutsideError } from '@clay/core';

import { spelled } from '../spelled';

/** What a provider answered, copied, so nothing after it reads the provider's own object, which may hold itself or run code when read. */
export interface Answer {
  readonly values: Record<string, unknown>;
  /** Each attribute that could not be copied, and why. */
  readonly unheld: ReadonlyMap<string, string>;
}

class TooDeep extends ExpectedError {}

/** The parts of a list or a record, each read once; undefined where the value is neither. */
function partsOf(value: unknown): unknown[] | Record<string, unknown> | undefined {
  return askOutsideNow(() => (Array.isArray(value) ? [...(value as unknown[])] : isRecord(value) ? { ...value } : undefined));
}

/** At most `levels` deep. A value of any other kind is kept as it is, for its type to refuse. */
function copyOf(value: unknown, levels: number): unknown {
  const parts = partsOf(value);
  if (parts === undefined) return value;
  if (levels === 0) throw new TooDeep(`is nested more than ${MAX_NESTING} levels deep`);
  if (Array.isArray(parts)) return parts.map((item) => copyOf(item, levels - 1));

  return Object.fromEntries(Object.entries(parts).map(([name, item]) => [name, copyOf(item, levels - 1)]));
}

/** The copy, or why there is none. */
export function copied(read: () => unknown, levels = MAX_NESTING): { value: unknown } | { why: string } {
  try {
    return { value: copyOf(askOutsideNow(read), levels) };
  } catch (error) {
    if (error instanceof TooDeep) return { why: error.message };
    if (error instanceof OutsideError) return { why: 'cannot be read' };
    throw error;
  }
}

/** What `read` takes from an answer once it is shown to be an object; `cause` is what went wrong before it. */
function readFrom<T>(type: string, did: string, value: unknown, read: (record: Record<string, unknown>) => T, cause?: unknown): T {
  let found: { read: T } | undefined;
  try {
    found = askOutsideNow(() => (isRecord(value) ? { read: read(value) } : undefined));
  } catch (error) {
    if (!(error instanceof OutsideError)) throw error;
    throw new ExpectedError(`${type} ${did} an object that cannot be read, which is a bug in the provider`, { cause: cause ?? error });
  }
  if (found === undefined) throw new ExpectedError(`${type} ${did} no object, which is a bug in the provider`, { cause });

  return found.read;
}

/** The parts of an answer that holds more than attributes, each read once and not copied yet. */
export function partsIn(type: string, did: string, value: unknown): Record<string, unknown> {
  return readFrom(type, did, value, (record) => ({ ...record }));
}

/** Each attribute is copied apart, so one that cannot be leaves the others. */
export function answerOf(type: string, did: string, value: unknown, cause?: unknown): Answer {
  const names = readFrom(type, did, value, (record) => Object.keys(record), cause);

  const values: [string, unknown][] = [];
  const unheld = new Map<string, string>();
  for (const name of names) {
    const copy = copied(() => (value as Record<string, unknown>)[name]);
    if ('why' in copy) unheld.set(name, copy.why);
    else values.push([name, copy.value]);
  }

  return { values: Object.fromEntries(values), unheld };
}

export function refuseUnheld(type: string, did: string, { unheld }: Answer): void {
  if (unheld.size === 0) return;

  const lines = [...unheld].map(([name, why]) => `  ${spelled([name])} ${why}`);
  throw new ExpectedError([`${type} ${did} what Clay cannot hold, which is a bug in the provider:`, ...lines].join('\n'));
}

/** Whether a state file can hold the value, whatever its type should be. A part left unset is written as left out. */
export function fitsState(value: unknown): boolean {
  if (Array.isArray(value)) return value.every((item) => fitsState(item));
  if (isRecord(value)) return Object.values(value).every((item) => fitsState(item));
  if (value === null || value === undefined || value instanceof ExactNumber) return true;

  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}
