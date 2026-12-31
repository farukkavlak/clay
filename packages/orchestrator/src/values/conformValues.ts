import { AttributePath, ExactNumber, isRecord, isUnknown, NumberError, ObjectType, Schema, Type, typeAt, UNKNOWN } from '@clay/provider';
import { didYouMean, ExpectedError, isExact, isMaybe, MAYBE, SENSITIVE } from '@clay/core';
import { Attributes, Position } from '@clay/parser';

import { itemTypes } from './itemTypes';
import { setOf } from './setMembers';
import { shown } from '../shown';
import { items, spelled } from '../spelled';
import { article, child, described, isNotNull, neverNull, nullSource, plainOf, sensitiveOf, unordered, Value, valueOf, withSensitive } from './Value';
import { isSensitive, mayBeAllSensitive } from './sensitive';
import { LARGER, MAX_SIZE, sizeOf } from './size';
import { withLeftOut } from './withLeftOut';

/** Carries the attribute, so the caller can report its position; undefined for a missing attribute. `atName` where the name itself is wrong. */
export class SchemaMismatch extends ExpectedError {
  constructor(
    message: string,
    readonly attribute?: string,
    readonly atName = false
  ) {
    super(message);
    this.name = 'SchemaMismatch';
  }
}

export function writtenAt(error: unknown, block: Attributes & { position: Position }): Position {
  if (!(error instanceof SchemaMismatch) || error.attribute === undefined) return block.position;

  return error.atName ? block.names[error.attribute] : block.attributes[error.attribute].position;
}

/** `set` is the offending name when it was written, so it has a position. */
export interface NameProblem {
  message: string;
  set?: string;
}

interface Names {
  known: string[];
  /** What a block may set, which a name it does not have may mean. */
  settable: string[];
  required: string[];
  /** Groups of which exactly one is set. */
  oneOf: string[][];
}

/** The attributes of each group a schema names with `oneOf`, in the schema's order. */
function groupsOf(schema: Schema): string[][] {
  const groups = new Map<string, string[]>();
  for (const [name, { oneOf }] of Object.entries(schema)) if (oneOf !== undefined) groups.set(oneOf, [...(groups.get(oneOf) ?? []), name]);

  return [...groups.values()];
}

/** `"a", "b" or "c"`. */
function listed(names: string[], last: 'or' | 'and'): string {
  const quoted = names.map((name) => `"${name}"`);
  return `${quoted.slice(0, -1).join(', ')} ${last} ${quoted.at(-1)}`;
}

export function namesOf(schema: Schema): Names {
  const known = Object.keys(schema);
  const settable = known.filter((name) => !schema[name].computed || schema[name].optional);
  return { known, settable, required: known.filter((name) => schema[name].required), oneOf: groupsOf(schema) };
}

function namesOfObject(type: ObjectType): Names {
  const known = Object.keys(type.attributes);
  return { known, settable: known, required: known.filter((name) => !type.optional?.includes(name)), oneOf: [] };
}

/** Reports an unknown name before a missing required one, and that before a group none of whose names is given. */
export function nameProblem(resource: string, { known, settable, required, oneOf }: Names, names: string[], within: AttributePath = []): NameProblem | undefined {
  const where = within.length > 0 ? ` in ${spelled(within)}` : '';

  const unnamed = names.find((name) => !known.includes(name));
  if (unnamed !== undefined) return { message: `${resource} has no attribute "${unnamed}"${where}${didYouMean(unnamed, settable)}`, set: unnamed };

  const missing = required.find((name) => !names.includes(name));
  if (missing !== undefined) return { message: `${resource} requires "${missing}"${where}` };

  const none = oneOf.find((group) => !group.some((name) => names.includes(name)));
  return none === undefined ? undefined : { message: `${resource} requires ${listed(none, 'or')}${where}` };
}

function mismatchAt(path: AttributePath, message: string): SchemaMismatch {
  return new SchemaMismatch(message, String(path[0]));
}

/** Allowed conversions: a number or bool to its text, a string to the number or bool it spells, and a collection to another. */
const TAKES: Record<Type['kind'], readonly Type['kind'][]> = {
  string: ['string', 'number', 'bool'],
  number: ['number', 'string'],
  bool: ['bool', 'string'],
  dynamic: [],
  list: ['list', 'set', 'tuple'],
  set: ['list', 'set', 'tuple'],
  tuple: ['list', 'set', 'tuple'],
  map: ['map', 'object'],
  object: ['map', 'object'],
};

function numberIn(value: Value, path: AttributePath): ExactNumber {
  try {
    return ExactNumber.parse(value.data as string);
  } catch (error) {
    if (error instanceof NumberError) throw mismatchAt(path, `${spelled(path)}: ${isSensitive(value) ? `${SENSITIVE} ${error.problem}` : error.message}`);
    throw error;
  }
}

function booleanIn(value: Value, path: AttributePath): boolean {
  const text = value.data as string;
  if (text === 'true' || text === 'false') return text === 'true';

  throw mismatchAt(path, `${spelled(path)}: ${isSensitive(value) ? SENSITIVE : shown(text)} is not a boolean, which is "true" or "false"`);
}

function primitive(kind: Type['kind'], value: Value, path: AttributePath): unknown {
  if (kind === 'string') return String(value.data);
  if (typeof value.data !== 'string') return value.data;

  return kind === 'number' ? numberIn(value, path) : booleanIn(value, path);
}

type Convert = (value: Value, to: Type, path: AttributePath) => Value;

function entriesConverted(value: Value, typeOf: (name: string) => Type, path: AttributePath, convert: Convert): Record<string, unknown> {
  return Object.fromEntries(Object.keys(value.data as Record<string, unknown>).map((name) => [name, convert(child(value, name), typeOf(name), [...path, name]).data]));
}

function itemsConverted(value: Value, typeOf: (index: number) => Type, path: AttributePath, convert: Convert): unknown[] {
  return (value.data as unknown[]).map((_, index) => convert(child(value, index), typeOf(index), [...path, index]).data);
}

/** A set is deduplicated and ordered after conversion. */
function collection(resource: string, value: Value, to: Type, path: AttributePath, convert: Convert): unknown {
  if (to.kind === 'list' || to.kind === 'set') {
    const elements = itemsConverted(value, () => to.element, path, convert);
    return to.kind === 'set' ? setOf(elements) : elements;
  }
  if (to.kind === 'map') return entriesConverted(value, () => to.element, path, convert);

  if (to.kind === 'tuple') {
    const { length } = value.data as unknown[];
    if (length !== to.elements.length) throw mismatchAt(path, `${spelled(path)} holds ${items(length)}, where ${resource} takes ${items(to.elements.length)}`);
    return itemsConverted(value, (index) => to.elements[index], path, convert);
  }

  const object = to as ObjectType;
  const named = nameProblem(resource, namesOfObject(object), Object.keys(value.data as Record<string, unknown>), path);
  if (named) throw mismatchAt(path, named.message);
  return withLeftOut(
    object,
    entriesConverted(value, (name) => object.attributes[name], path, convert)
  );
}

interface Part {
  from: Type;
  to: Type;
  path: AttributePath;
  holds: boolean;
}

function targetAt(to: Type, key: string | number): Type | undefined {
  if (to.kind === 'tuple' && typeof key === 'number') return to.elements[key];
  // An object source has been checked to name only attributes the target has.
  if (to.kind === 'object' && typeof key === 'string') return to.attributes[key];

  return to.kind === 'list' || to.kind === 'set' || to.kind === 'map' ? to.element : undefined;
}

/** What each part of a type is to become. A collection holds one type for all its items, so it names no place. */
function partsOf(from: Type, to: Type, path: AttributePath): Part[] {
  if (from.kind === 'list' || from.kind === 'set' || from.kind === 'map') return itemTypes(to).map((target) => ({ from: from.element, to: target, path, holds: true }));

  const placed: [string | number, Type][] = from.kind === 'tuple' ? [...from.elements.entries()] : from.kind === 'object' ? Object.entries(from.attributes) : [];
  return placed.flatMap(([key, type]) => {
    const target = targetAt(to, key);
    return target === undefined ? [] : [{ from: type, to: target, path: [...path, key], holds: false }];
  });
}

function shapeFits(resource: string, from: Type, to: Type, path: AttributePath): void {
  if (from.kind === 'tuple' && to.kind === 'tuple' && from.elements.length !== to.elements.length)
    throw mismatchAt(path, `${spelled(path)} holds ${items(from.elements.length)}, where ${resource} takes ${items(to.elements.length)}`);
  if (from.kind !== 'object' || to.kind !== 'object') return;

  const named = nameProblem(resource, namesOfObject(to), Object.keys(from.attributes), path);
  if (named) throw mismatchAt(path, named.message);
}

/** A value not known yet has its type, so a part that can never become what the schema takes is refused before apply. */
function typesFit(resource: string, from: Type, to: Type, path: AttributePath, holds = false): void {
  if (from.kind === 'dynamic' || to.kind === 'dynamic') return;
  if (!TAKES[to.kind].includes(from.kind)) throw mismatchAt(path, `${spelled(path)} ${holds ? 'holds' : 'is'} ${article(from.kind)}, where ${resource} takes ${article(to.kind)}`);

  shapeFits(resource, from, to, path);
  for (const part of partsOf(from, to, path)) typesFit(resource, part.from, part.to, part.path, part.holds);
}

/** Only a set can hold a set with an unknown member before apply. */
function knownLater(value: Value, to: Type): boolean {
  return isUnknown(value.data) || (to.kind !== 'set' && unordered(value));
}

/** For `dynamic`, a set with an unknown member becomes UNKNOWN, since its data alone would read as a list. */
function ordered(value: Value): unknown {
  if (unordered(value)) return UNKNOWN;
  if (Array.isArray(value.data)) return value.data.map((_, index) => ordered(child(value, index)));
  if (isRecord(value.data)) return Object.fromEntries(Object.keys(value.data).map((name) => [name, ordered(child(value, name))]));

  return value.data;
}

/**
 * A set is sorted and holds each member once, so a path into one ends at the set; one that may be sensitive, or that is not held for certain, still only may be.
 * A member has no key or place, so none is exact.
 */
function endedAtSet(type: Type, path: AttributePath, certain: () => boolean): AttributePath[] {
  let current = type;

  for (const [index, step] of path.entries()) {
    if (current.kind === 'set' && isExact(path)) return [];
    if (current.kind === 'set') return [isMaybe(path) || !certain() ? [...path.slice(0, index), MAYBE] : path.slice(0, index)];
    current = typeAt(current, step);
  }
  return [path];
}

/** `result` with the sensitive parts of the value it was made from, which keeps its steps. */
export function sensitiveAs(value: Value, result: Value): Value {
  return withSensitive(
    result,
    sensitiveOf(value).flatMap((path) => endedAtSet(result.type, path, () => isSensitive(withSensitive(value, [path]))))
  );
}

/** A mismatch inside a value sensitive as a whole is told at the value: a key, an item's place and how many there are, are parts of it. */
export function toldWhole<T>(resource: string, value: Value, path: AttributePath, convert: () => T): T {
  try {
    return convert();
  } catch (error) {
    if (!(error instanceof SchemaMismatch) || !mayBeAllSensitive(value)) throw error;
    throw mismatchAt(path, `${spelled(path)} does not fit what ${resource} takes; it is sensitive, so its parts are not shown`);
  }
}

/** An unknown is checked only by its type here; it is checked again at apply. */
function plain(resource: string, value: Value, to: Type, path: AttributePath): Value {
  if (to.kind === 'dynamic') return valueOf(value.type, ordered(value));
  if (value.data === null) return valueOf(to, null);

  const from = value.type.kind;
  if (from !== 'dynamic' && !TAKES[to.kind].includes(from)) throw mismatchAt(path, `${spelled(path)} is ${described(value)}, where ${resource} takes ${article(to.kind)}`);
  if (knownLater(value, to)) {
    toldWhole(resource, value, path, () => typesFit(resource, value.type, to, path));
    return valueOf(to, UNKNOWN);
  }

  const convert: Convert = (item, type, at) => plain(resource, item, type, at);
  const isPrimitive = to.kind === 'string' || to.kind === 'number' || to.kind === 'bool';
  return valueOf(to, isPrimitive ? primitive(to.kind, value, path) : toldWhole(resource, value, path, () => collection(resource, value, to, path, convert)));
}

export function converted(resource: string, value: Value, to: Type, path: AttributePath): Value {
  const result = sensitiveAs(value, plain(resource, value, to, path));

  return isNotNull(value) ? neverNull(result) : result;
}

/** A value not known yet may be null, so only known ones count as two; the apply checks again. Names the second set, or the first written. */
function checkOneOf(resource: string, group: string[], config: Record<string, Value>): void {
  const written = Object.keys(config).filter((name) => group.includes(name));
  const given = written.filter((name) => config[name].data !== null);

  const known = given.filter((name) => !isUnknown(config[name].data));
  if (known.length > 1) throw new SchemaMismatch(`${resource} takes only one of ${listed(group, 'and')}`, known[1], true);

  const first = written.at(0);
  if (given.length === 0) throw new SchemaMismatch(`${resource} requires ${listed(group, 'or')}${nullSource(first === undefined ? undefined : config[first])}`, first);
}

/** A name set to null counts as missing, so a required one is refused at its position. */
function checkNames(resource: string, schema: Schema, config: Record<string, Value>): void {
  const named = nameProblem(resource, { known: Object.keys(schema), settable: Object.keys(schema), required: [], oneOf: [] }, Object.keys(config));
  if (named) throw new SchemaMismatch(named.message, named.set, true);

  const missing = namesOf(schema).required.find((name) => !Object.hasOwn(config, name) || config[name].data === null);
  if (missing !== undefined) throw new SchemaMismatch(`${resource} requires "${missing}"${nullSource(config[missing])}`, Object.hasOwn(config, missing) ? missing : undefined);

  for (const group of groupsOf(schema)) checkOneOf(resource, group, config);
}

/**
 * Converts configuration values to the schema's types, keeping their marks. A name set to null is dropped.
 * Names are checked here too, since a saved plan's values reach the apply without the load-time check.
 */
export function conformed(resource: string, schema: Schema, config: Record<string, Value>): Record<string, Value> {
  checkNames(resource, schema, config);
  if (sizeOf(plainOf(config)) > MAX_SIZE) throw new SchemaMismatch(`${resource} is given values ${LARGER} together`);

  const given = Object.entries(config).filter(([, value]) => value.data !== null);
  return Object.fromEntries(given.map(([name, value]) => [name, converted(resource, value, schema[name].type, [name])]));
}

/** As the provider receives them, which sees no mark. */
export function conformValues(resource: string, schema: Schema, config: Record<string, Value>): Record<string, unknown> {
  return plainOf(conformed(resource, schema, config));
}
