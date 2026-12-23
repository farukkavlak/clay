import {
  AttributePath,
  containsUnknown,
  ExactNumber,
  Identity,
  isRecord,
  isType,
  isUnknown,
  MAX_NESTING,
  nestingOf,
  Refusal,
  Schema,
  SCHEMA_FLAGS,
  SchemaDefinition,
  typeNestingOf,
  unknownPaths,
} from '@clay/provider';
import { ExpectedError, Marks, marksOnly, OutsideError, readable, touchesSensitive } from '@clay/core';
import { Mismatch, offFinal } from '@clay/planner';
import { isDeepStrictEqual } from 'node:util';

import { shown } from '../shown';
import { spelled } from '../spelled';
import { TypeMismatch, typedValues } from '../values/typed';
import { plainOf, Value } from '../values/Value';

/** What a provider gives is read only once it is shown to be an object. */
export function checkObject(type: string, did: string, value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw new ExpectedError(`${type} ${did} no object, which is a bug in the provider`);
}

/** Nothing where the values do not say yet, or a key and a name. */
export function checkIdentity(type: string, identity: unknown): Identity | undefined {
  if (identity === undefined) return undefined;
  if (!isRecord(identity) || typeof identity.key !== 'string' || typeof identity.name !== 'string')
    throw new ExpectedError(`${type} gave an identity with no key or name, which is a bug in the provider`);

  return { key: identity.key, name: identity.name };
}

/** Says that a sensitive value differs and nothing of either value, as the difference itself could give it away. */
export function undisclosed(path: AttributePath): string {
  return `${spelled(path)}: inconsistent values for sensitive attribute`;
}

function differs({ path, planned, returned }: Mismatch): string {
  const at = spelled(path);

  if (planned === undefined) return `${at} = ${shown(returned)}, which the plan did not have`;
  if (returned === undefined) return `${at} is missing, where the plan showed ${shown(planned)}`;

  return `${at} = ${shown(returned)}, where the plan showed ${shown(planned)}`;
}

const steps = {
  apply: { did: 'returned', unknown: () => 'is not known; an apply returns every value' },
  plan: { did: 'planned at apply', unknown: (planned: unknown) => `is not known, where the plan showed ${shown(planned)}` },
};

/** The plan was approved as shown, so any deviation is a provider bug and stops the run. */
export function inconsistent(type: string, step: keyof typeof steps, mismatches: Mismatch[], sensitive: readonly AttributePath[]): Error {
  const { did, unknown } = steps[step];
  const describe = (mismatch: Mismatch) => (isUnknown(mismatch.returned) ? `${spelled(mismatch.path)} ${unknown(mismatch.planned)}` : differs(mismatch));
  const line = (mismatch: Mismatch) => (touchesSensitive(sensitive, mismatch.path) ? undisclosed(mismatch.path) : describe(mismatch));

  return new ExpectedError([`${type} ${did} what the plan did not show, which is a bug in the provider:`, ...mismatches.map((mismatch) => `  ${line(mismatch)}`)].join('\n'));
}

function unknownIn(name: string, value: unknown): string[] {
  return unknownPaths(value, [name]).map((path) => `${spelled(path)} is not known; a read returns every value`);
}

function oddRead(schema: Schema, name: string, value: unknown): string[] {
  const unknown = unknownIn(name, value);
  if (unknown.length > 0) return unknown;

  return Object.hasOwn(schema, name) ? [] : [`${name} = ${shown(value)}, which the schema does not have`];
}

function refuse(type: string, what: string, schema: Schema, read: Record<string, unknown>): void {
  const lines = Object.entries(read).flatMap(([name, value]) => oddRead(schema, name, value));
  if (lines.length > 0) throw new ExpectedError([`${type} read what the ${what} cannot hold, which is a bug in the provider:`, ...lines.map((odd) => `  ${odd}`)].join('\n'));
}

/** Plans are made against a read, so an unknown or a name outside the schema is refused. */
export function checkRead(type: string, schema: Schema, read: Record<string, unknown>): void {
  refuse(type, 'resource', schema, read);
}

/** References read this directly, so an unknown or a name outside the schema is refused. */
export function checkDataSourceRead(type: string, schema: Schema, read: Record<string, unknown>): void {
  refuse(type, 'data source', schema, read);
}

/** What the configuration gave belongs to the configuration, so a read may leave it out but not change it. */
export function checkDataSourceGiven(type: string, schema: Schema, given: Record<string, unknown>, read: Record<string, unknown>, sensitive: readonly AttributePath[]): void {
  const both = Object.keys(given).filter((name) => Object.hasOwn(read, name));
  const only = (values: Record<string, unknown>) => Object.fromEntries(both.map((name) => [name, values[name]]));
  const changed = offFinal(schema, only(given), only(read));
  if (changed.length === 0) return;

  const lines = changed.map(({ path, planned, returned }) =>
    touchesSensitive(sensitive, path) ? `  ${undisclosed(path)}` : `  ${spelled(path)} = ${shown(returned)}, where the configuration gave ${shown(planned)}`
  );
  throw new ExpectedError([`${type} read what its configuration did not give, which is a bug in the provider:`, ...lines].join('\n'));
}

/** Otherwise a bad definition would only fail when a saved plan holding it is read back. */
function checkDefinitions(named: string, schema: unknown, owner = 'provider'): asserts schema is Schema {
  if (!isRecord(schema)) throw new ExpectedError(`${named} gives no schema, which is a bug in the ${owner}`);

  for (const [name, definition] of Object.entries(schema)) {
    if (!isRecord(definition)) throw new ExpectedError(`${named} gives ${name} no definition, which is a bug in the ${owner}`);
    if (!isType(definition.type)) throw new ExpectedError(`${named} gives ${name} a type Clay cannot read, which is a bug in the ${owner}`);
    if (typeNestingOf(definition.type) > MAX_NESTING)
      throw new ExpectedError(`${named} gives ${name} a type nested more than ${MAX_NESTING} levels deep, which is a bug in the ${owner}`);
    const flag = SCHEMA_FLAGS.find((each) => definition[each] !== undefined && typeof definition[each] !== 'boolean');
    if (flag !== undefined) throw new ExpectedError(`${named} gives ${name} a ${flag} that is no boolean, which is a bug in the ${owner}`);
  }
}

function sensitiveWithProblem(schema: Schema, name: string, { computed, sensitiveWith }: SchemaDefinition): string | undefined {
  if (sensitiveWith === undefined) return undefined;
  if (!Array.isArray(sensitiveWith) || !sensitiveWith.every((other) => typeof other === 'string')) return 'something other than a list of names';
  if (!computed) return 'others, which it does not compute; only a computed value can be';
  if (sensitiveWith.includes(name)) return 'itself';
  const unknown = sensitiveWith.find((other) => !Object.hasOwn(schema, other));
  return unknown === undefined ? undefined : `${unknown}, an attribute it does not have`;
}

/** A value made from another must name one the configuration can give, or no mark would ever reach it. */
function checkSensitiveWith(named: string, schema: Schema): void {
  for (const [name, definition] of Object.entries(schema)) {
    const problem = sensitiveWithProblem(schema, name, definition);
    if (problem) throw new ExpectedError(`${named} marks ${name} sensitive with ${problem}, which is a bug in the provider`);
  }
}

/** Why an attribute cannot be in its group of which exactly one is set: as the only one, it would just be required. */
function oneOfProblem(schema: Schema, name: string, { oneOf, required, computed, default: given }: SchemaDefinition): string | undefined {
  if (oneOf === undefined) return undefined;
  if (typeof oneOf !== 'string') return `gives ${name} a oneOf that is no name`;

  const inGroup = `puts ${name} in the group ${JSON.stringify(oneOf)}`;
  if (required) return `${inGroup} and requires it too`;
  if (computed) return `${inGroup} and computes it too`;
  if (given !== undefined) return `${inGroup} and gives it a default too`;
  const others = Object.keys(schema).filter((other) => other !== name && schema[other].oneOf === oneOf);
  return others.length === 0 ? `puts ${name} alone in the group ${JSON.stringify(oneOf)}, which needs another` : undefined;
}

function checkOneOf(named: string, schema: Schema, owner = 'provider'): void {
  for (const [name, definition] of Object.entries(schema)) {
    const problem = oneOfProblem(schema, name, definition);
    if (problem) throw new ExpectedError(`${named} ${problem}, which is a bug in the ${owner}`);
  }
}

/** As a plan holds it, or undefined where its type does not hold it. */
function heldDefault(name: string, definition: SchemaDefinition): unknown {
  try {
    return plainOf(typedValues({ [name]: definition }, { [name]: definition.default }))[name];
  } catch (error) {
    if (error instanceof TypeMismatch) return undefined;
    throw error;
  }
}

/** A default stands in for what the configuration leaves out, so it must be a value the configuration could set, written as a plan holds it. */
function checkDefault(type: string, name: string, definition: SchemaDefinition): void {
  const bug = (problem: string) => new ExpectedError(`${type} gives ${name} a default${problem}, which is a bug in the provider`);

  if (definition.default === undefined) return;
  if (definition.default === null) throw bug(' of null');
  if (nestingOf(definition.default) > MAX_NESTING) throw bug(` nested more than ${MAX_NESTING} levels deep`);
  if (containsUnknown(definition.default)) throw bug(' that is not known');
  if (definition.required) throw bug(', but it is required');
  if (definition.computed) throw bug(', but it computes it');

  const held = heldDefault(name, definition);
  if (held === undefined) throw bug(' its type does not hold');
  if (!isDeepStrictEqual(held, definition.default)) throw bug(` its type holds as ${shown(held)}`);
}

/** An invalid schema is a provider bug, refused before anything is planned with it. */
export function checkSchema(type: string, schema: unknown): Schema {
  checkDefinitions(type, schema);
  checkSensitiveWith(type, schema);
  for (const [name, definition] of Object.entries(schema)) {
    if (definition.kept && !definition.computed)
      throw new ExpectedError(`${type} keeps ${name}, which it does not compute; only a computed value can be kept, which is a bug in the provider`);
    checkDefault(type, name, definition);
  }
  checkOneOf(type, schema);

  return schema;
}

/** What only takes what the configuration gives has nothing planned or computed, so a flag about that is a bug in it. */
function checkGivenOnly(what: string, owner: string, schema: unknown): Schema {
  checkDefinitions(what, schema, owner);
  for (const [name, definition] of Object.entries(schema)) {
    const flag = (['forceNew', 'computed', 'optional', 'kept', 'sensitiveWith', 'default'] as const).find((key) => definition[key] !== undefined);
    if (flag) throw new ExpectedError(`${what} gives ${name} ${flag}, but only a resource takes it, which is a bug in the ${owner}`);
  }
  checkOneOf(what, schema, owner);

  return schema;
}

export function checkProvisionerSchema(type: string, schema: unknown): Schema {
  return checkGivenOnly(`provisioner ${type}`, 'provisioner', schema);
}

export function checkConfigSchema(name: string, schema: unknown): Schema {
  return checkGivenOnly(`provider "${name}"`, 'provider', schema);
}

/** A data source is only read, so `forceNew` or `kept` in its schema is a provider bug. */
export function checkDataSourceSchema(type: string, schema: unknown): Schema {
  checkDefinitions(`data source ${type}`, schema);
  checkSensitiveWith(`data source ${type}`, schema);
  for (const [name, definition] of Object.entries(schema)) {
    const flag = definition.forceNew ? 'forceNew' : definition.kept ? 'kept' : undefined;
    if (flag) throw new ExpectedError(`data source ${type} marks ${name} ${flag}, but only a resource can be ${flag}, which is a bug in the provider`);
    if (definition.default !== undefined) throw new ExpectedError(`data source ${type} gives ${name} a default, but only a resource can have one, which is a bug in the provider`);
  }
  checkOneOf(`data source ${type}`, schema);

  return schema;
}

/** Names what is nested too deep for Clay to hold, since every walk over a value recurses. */
export function tooDeep(values: Record<string, unknown>): string[] {
  return Object.keys(values).filter((name) => nestingOf(values[name]) > MAX_NESTING);
}

/** Refused before anything walks it, which could overflow the stack. */
export function checkNesting(type: string, did: string, values: unknown): asserts values is Record<string, unknown> {
  checkObject(type, did, values);
  const lines = tooDeep(values).map((name) => `  ${spelled([name])} is nested more than ${MAX_NESTING} levels deep`);
  if (lines.length > 0) throw new ExpectedError([`${type} ${did} what Clay cannot hold, which is a bug in the provider:`, ...lines].join('\n'));
}

/** A value of the wrong type or nested too deep is a provider bug; `did` names the step in the message. */
export function heldBy(type: string, did: string, schema: Schema, values: unknown): Record<string, Value> {
  checkNesting(type, did, values);
  try {
    return typedValues(schema, values);
  } catch (error) {
    if (error instanceof TypeMismatch) throw new ExpectedError(`${type} ${did} what its schema does not hold, which is a bug in the provider: ${error.message}`, { cause: error });
    throw error;
  }
}

/** What a provider is sent, with the paths marked sensitive in it. */
export interface Sent {
  readonly sensitive: readonly AttributePath[];
  readonly values: readonly Record<string, unknown>[];
}

/** A path the schema marks names its attribute whether a value is sent or not; only a value sent can be quoted. */
const holdsValue = ({ sensitive, values }: Sent): boolean =>
  sensitive.some(([name]) => values.some((sent) => Object.hasOwn(sent, name) && sent[name] !== null && !isUnknown(sent[name])));

/** Whether what a provider is sent holds a sensitive value it could quote. */
export const sendsSensitive = (sent: readonly Sent[]): boolean => sent.some((part) => holdsValue(part));

/** The texts a value holds, keys too; an empty one is in every message, and tells nothing. */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return value === '' ? [] : [value];
  if (value instanceof ExactNumber || typeof value === 'boolean') return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => textsIn(item));
  if (isRecord(value)) return Object.entries(value).flatMap(([key, item]) => [...textsIn(key), ...textsIn(item)]);

  return [];
}

/** The texts of the parts `marks` reach. A text or number counts too where they name a part inside it, as the value is not what they were made for. */
function textsUnder(value: unknown, marks: Marks): string[] {
  if (marks.whole() || marks.maybeWhole() || marks.somewhere()) return textsIn(value);
  if (Array.isArray(value)) return value.flatMap((item, index) => textsUnder(item, marks.under(index)));
  if (isRecord(value)) return Object.entries(value).flatMap(([key, item]) => textsUnder(item, marks.under(key)));

  return marksOnly(marks.paths()).length > 0 ? textsIn(value) : [];
}

const sensitiveTexts = ({ sensitive, values }: Sent): string[] => values.flatMap((given) => textsUnder(given, Marks.of(sensitive)));

/** Which list of a refusal names the settings sent: a call's own, or those of the provider's block. */
export type Whose = 'quotes' | 'quotesConfig';

/** The names a refusal quotes the values of; undefined where they cannot be read, as reading them runs the provider's code. */
function namesIn(refusal: Refusal, whose: Whose): string[] | undefined {
  try {
    const quotes: unknown = refusal[whose];
    if (!Array.isArray(quotes)) return undefined;

    const names: unknown[] = [...quotes];
    return names.every((name): name is string => typeof name === 'string') ? names : undefined;
  } catch {
    return undefined;
  }
}

/** Whether one of `names` holds a sensitive value sent. */
const sendsSensitiveIn = (sent: readonly Sent[], names: readonly string[]): boolean =>
  sent.some(({ sensitive, values }) => holdsValue({ sensitive: sensitive.filter(([name]) => typeof name === 'string' && names.includes(name)), values }));

/** A refusal with the `message` read from it, each part read once, as reading it runs the provider's code; undefined where a list cannot be read. */
function refusalIn(error: unknown, message: () => string): Refusal | undefined {
  if (!(error instanceof Refusal)) return undefined;

  const quotes = namesIn(error, 'quotes');
  const quotesConfig = namesIn(error, 'quotesConfig');
  if (quotes === undefined || quotesConfig === undefined) return undefined;

  return new Refusal(message(), { quotes, quotesConfig });
}

/** Undefined where a refusal has no shorter reason, or one that cannot be read, as reading it runs the provider's code. */
function shorterIn(error: unknown): Refusal | undefined {
  try {
    if (!(error instanceof Refusal)) return undefined;

    const { shorter } = error;
    return refusalIn(shorter, () => readable(() => shorter?.message));
  } catch {
    return undefined;
  }
}

/** Whether the provider names no sensitive setting among those it quotes, and the text holds no sensitive value sent. */
const mayShow = (refusal: Refusal, sent: readonly Sent[], whose: Whose): boolean =>
  !sendsSensitiveIn(sent, refusal[whose]) && !sent.flatMap((part) => sensitiveTexts(part)).some((text) => refusal.message.includes(text));

/**
 * The reason, or the shorter one where only that may be shown. It is a copy of what was checked. It keeps its lists and a shorter one that
 * passed, as the reason may be checked again, against other values.
 */
function plainReason({ thrown, message }: OutsideError, sent: readonly Sent[], whose: Whose): Refusal | undefined {
  const refusal = refusalIn(thrown, () => message);
  if (refusal === undefined) return undefined;

  const given = shorterIn(thrown);
  const shorter = given !== undefined && mayShow(given, sent, whose) ? given : undefined;
  if (!mayShow(refusal, sent, whose)) return shorter;

  return new Refusal(refusal.message, { quotes: refusal.quotes, quotesConfig: refusal.quotesConfig, shorter });
}

/** Why a call failed, left out as a value given to it is sensitive; the message says which call. */
export class HiddenReason extends ExpectedError {
  constructor(type: string, doing: string) {
    super(`${type} failed ${doing}; a value given to it is sensitive, so the reason is not shown`);
    this.name = 'HiddenReason';
  }
}

/**
 * A provider words what it throws itself, a string too, and may quote what it was given, so with a sensitive value sent none of it is
 * shown, but a reason the provider says quotes none of them. `whose` is the list of the reason that names the settings `sent` holds.
 */
export async function hidingReason<T>(type: string, sent: readonly Sent[], ask: () => Promise<T>, doing = 'on its configuration', whose: Whose = 'quotes'): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof OutsideError) || !sendsSensitive(sent)) throw error;

    const shown = plainReason(error, sent, whose);
    throw shown === undefined ? new HiddenReason(type, doing) : new OutsideError(shown);
  }
}
