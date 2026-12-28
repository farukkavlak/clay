import { ExactNumber, isRecord, MAX_NESTING, Schema } from '@clay/provider';
import { askOutsideNow, ExpectedError, OutsideError } from '@clay/core';

import { spelled } from '../spelled';

/** What a provider answered, copied, so nothing after it reads the provider's own object, which may hold itself or run code when read. */
export interface Answer {
  readonly values: Record<string, unknown>;
  /** Each attribute that could not be copied, and why. */
  readonly unheld: ReadonlyMap<string, string>;
}

const MEGABYTES = 64;

/** What an answer or a schema may still take: about the characters it is in a state file, before any is escaped. A state is one text, which Node holds up to about 512 MB. */
export class Room {
  left = MEGABYTES * 1024 * 1024;
}

/** Why a value is not copied, to follow its name. */
class NotCopied extends ExpectedError {}

const tooLarge = () => new NotCopied(`is larger than ${MEGABYTES} MB`);

/** The quotes, the comma and the end of the line. */
const AROUND = 4;

/** The parts of a list or a record, each read once; undefined where the value is neither. A list is not read where it has more items than `most`. */
function partsOf(value: unknown, most: number): unknown[] | Record<string, unknown> | 'too many' | undefined {
  return askOutsideNow(() => {
    if (!Array.isArray(value)) return isRecord(value) ? { ...value } : undefined;
    return value.length > most ? 'too many' : [...(value as unknown[])];
  });
}

function lengthOf(value: unknown): number {
  if (typeof value === 'string') return value.length;
  return askOutsideNow(() => (value instanceof ExactNumber ? value.toString().length : 0));
}

/** Copies at most `levels` deep, and no more than there is room for: a small value stands for a huge one where it holds a part many times. */
class Copier {
  constructor(
    private readonly room: Room,
    private readonly levels: number
  ) {}

  /** A value of any other kind than a list or a record is kept as it is, for its type to refuse. */
  copyOf(value: unknown, depth = 0): unknown {
    this.take(2 * depth + AROUND);
    const parts = partsOf(value, this.room.left / AROUND);
    if (parts === 'too many') throw tooLarge();
    if (parts === undefined) {
      this.take(lengthOf(value));
      return value;
    }
    if (depth === this.levels) throw new NotCopied(`is nested more than ${MAX_NESTING} levels deep`);
    if (Array.isArray(parts)) return parts.map((item) => this.copyOf(item, depth + 1));

    return Object.fromEntries(
      Object.entries(parts).map(([name, item]) => {
        this.take(name.length);
        return [name, this.copyOf(item, depth + 1)];
      })
    );
  }

  private take(size: number): void {
    this.room.left -= size;
    if (this.room.left < 0) throw tooLarge();
  }
}

/** The copy, or why there is none, which then takes no room. */
export function copied(read: () => unknown, room: Room, levels = MAX_NESTING): { value: unknown } | { why: string } {
  const { left } = room;
  try {
    return { value: new Copier(room, levels).copyOf(askOutsideNow(read)) };
  } catch (error) {
    room.left = left;
    if (error instanceof NotCopied) return { why: error.message };
    if (error instanceof OutsideError) return { why: 'cannot be read' };
    throw error;
  }
}

/** Whether a state file can hold the value, whatever its type should be. A part left unset is written as left out. */
export function fitsState(value: unknown): boolean {
  if (Array.isArray(value)) return value.every((item) => fitsState(item));
  if (isRecord(value)) return Object.values(value).every((item) => fitsState(item));
  if (value === null || value === undefined || value instanceof ExactNumber) return true;

  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}

const NO_OBJECT = 'no object';

/** An answer whose attributes cannot be read as those of a plain object. */
export class NoObject extends ExpectedError {
  constructor(
    type: string,
    did: string,
    readonly what: string,
    options: ErrorOptions
  ) {
    super(`${type} ${did} ${what}, which is a bug in the provider`, options);
    this.name = 'NoObject';
  }
}

/** What `read` takes from an answer once it is shown to be an object; `cause` is what went wrong before it. */
function readFrom<T>(type: string, did: string, value: unknown, read: (record: Record<string, unknown>) => T, cause?: unknown): T {
  let found: { read: T } | { what: string };
  try {
    found = askOutsideNow(() => {
      if (isRecord(value)) return { read: read(value) };
      return { what: typeof value === 'object' && value !== null && !Array.isArray(value) ? 'an object that is not a plain one' : NO_OBJECT };
    });
  } catch (error) {
    if (!(error instanceof OutsideError)) throw error;
    throw new NoObject(type, did, 'an object that cannot be read', { cause: cause ?? error });
  }
  if ('what' in found) throw new NoObject(type, did, found.what, { cause });

  return found.read;
}

/** The parts of an answer that holds more than attributes, each read once and not copied yet. */
export function partsIn(type: string, did: string, value: unknown): Record<string, unknown> {
  return readFrom(type, did, value, (record) => ({ ...record }));
}

/** Each attribute is copied apart, so one that cannot be leaves the others. */
export function answerOf(type: string, did: string, value: unknown, cause?: unknown): Answer {
  const names = readFrom(type, did, value, (record) => Object.keys(record), cause);
  const room = new Room();

  const values: [string, unknown][] = [];
  const unheld = new Map<string, string>();
  for (const name of names) {
    const copy = copied(() => (value as Record<string, unknown>)[name], room);
    if ('why' in copy) unheld.set(name, copy.why);
    else values.push([name, copy.value]);
  }

  return { values: Object.fromEntries(values), unheld };
}

/** What can be told of an answer that is no plain object, as an instance of a class: what it has under the names of the schema. */
function salvaged(schema: Schema, value: Record<string, unknown>): Answer | undefined {
  const room = new Room();
  const values: [string, unknown][] = [];
  const unheld = new Map<string, string>();
  for (const name of Object.keys(schema)) {
    const copy = copied(() => value[name], room);
    if ('why' in copy) unheld.set(name, copy.why);
    else if (copy.value === undefined || copy.value === null || !fitsState(copy.value)) unheld.set(name, 'is not given');
    else values.push([name, copy.value]);
  }

  return values.length > 0 ? { values: Object.fromEntries(values), unheld } : undefined;
}

/** As `answerOf`, where the object exists: `problem` is why the answer is refused, though something of it can be kept. Throws it where nothing can. */
export function madeIn(type: string, did: string, schema: Schema, value: unknown, cause?: unknown): { answer: Answer; problem?: NoObject } {
  try {
    return { answer: answerOf(type, did, value, cause) };
  } catch (error) {
    if (!(error instanceof NoObject) || error.what === NO_OBJECT) throw error;
    const answer = salvaged(schema, value as Record<string, unknown>);
    if (answer === undefined) throw error;

    return { answer, problem: error };
  }
}

export function refuseUnheld(type: string, did: string, { unheld }: Answer): void {
  if (unheld.size === 0) return;

  const lines = [...unheld].map(([name, why]) => `  ${spelled([name])} ${why}`);
  throw new ExpectedError([`${type} ${did} what Clay cannot hold, which is a bug in the provider:`, ...lines].join('\n'));
}
