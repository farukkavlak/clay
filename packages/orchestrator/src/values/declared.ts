import { EVERY_ITEM, ExpectedError, isExact, isMaybe, isSomewhere, MAYBE, stepsOf } from '@clay/core';
import { AttributePath, CollectionType, isRecord, isUnknown, ObjectType, Type, typeAt, types } from '@clay/provider';
import { AttributeValue, TypeDefaults } from '@clay/parser';

import { converted, SchemaMismatch, toldWhole } from './conformValues';
import { setOf } from './setMembers';
import { itemTypes, mapItems } from './itemTypes';
import { convertedLater, joinedLater, laterOf, unified, unjoined, Unjoinable } from './unify';
import { allSensitiveIf, child, mayBeSensitive, objectOf, sensitiveOf, tupleOf, unknownValue, unordered, Value, valueOf } from './Value';
import { fewest, givesWay, isSensitive, wholeAs } from './sensitive';

/** `read` evaluates a default, which is always a constant. */
export interface Defaults {
  tree: TypeDefaults;
  read: (node: AttributeValue) => Value;
}

/** Own keys only, since an attribute may be named `constructor`. */
function ownIn<T>(record: Record<string, T> | undefined, name: string | number): T | undefined {
  return record && Object.hasOwn(record, name) ? record[name] : undefined;
}

function namesAny(type: Type): boolean {
  return type.kind === 'dynamic' || itemTypes(type).some((item) => namesAny(item));
}

function namesOptional(type: Type): boolean {
  return (type.kind === 'object' && (type.optional?.length ?? 0) > 0) || itemTypes(type).some((item) => namesOptional(item));
}

/** Replaces each `any` with the found type, which keeps the places `laterOf` marks; a collection's items share one type, as with `tolist`. */
function settled(declared: Type, found: Type): Type {
  if (!namesAny(declared)) return declared;
  if (declared.kind === 'dynamic') return found;
  if ('element' in declared) return types[declared.kind](settled(declared.element, joinedLater(itemTypes(found))));

  return mapItems(declared, (type, step) => settled(type, typeAt(found, step)));
}

/** After filling, every attribute is present, so all become required. */
export function required(type: Type): Type {
  if (!namesOptional(type)) return type;

  const items = mapItems(type, required);
  return items.kind === 'object' ? types.object(items.attributes) : items;
}

/** A list or set taken as a tuple, or a map taken as an object, comes to the declared shape, each place filled in as it says. */
function filledItemsType(type: CollectionType, declared: Type, fill: (type: Type, declared: Type) => Type): Type {
  const isMapping = type.kind === 'map';
  if (declared.kind === (isMapping ? 'object' : 'tuple')) return mapItems(declared, (item) => fill(type.element, item));

  return 'element' in declared ? types[type.kind](fill(type.element, declared.element)) : type;
}

/** The type a value not known yet will have once its defaults are filled in: each optional attribute it leaves out is added. */
function filledType(type: Type, declared: Type): Type {
  if (!namesOptional(declared)) return type;

  if ('element' in type) return filledItemsType(type, declared, filledType);

  const given = mapItems(type, (item, step) => filledType(item, typeAt(declared, step)));
  if (given.kind !== 'object' || declared.kind !== 'object') return given;

  const left = (declared.optional ?? []).filter((name) => !Object.hasOwn(given.attributes, name)).map((name) => [name, declared.attributes[name]]);
  return types.object({ ...given.attributes, ...Object.fromEntries(left) }, given.optional && [...given.optional]);
}

/** The defaults inside what is at the end of `steps`, or inside any item for EVERY_ITEM. */
function defaultsAt(defaults: TypeDefaults, steps: AttributePath): TypeDefaults[] {
  let trees = [defaults];
  for (const step of steps)
    trees = trees.flatMap(({ element, within }) => [element, ...(step === EVERY_ITEM ? Object.values(within ?? {}) : [ownIn(within, step)])]).filter((tree) => tree !== undefined);

  return trees;
}

/** Whether what is marked at `path` may be a null that a default replaces. Of one sensitive somewhere, any part with a default may be. */
function mayBeReplaced(path: AttributePath, defaults: TypeDefaults): boolean {
  const steps = stepsOf(path);
  if (isSomewhere(path)) return defaultsAt(defaults, steps).length > 0;

  const last = steps.at(-1);
  if (last === undefined) return false;

  return defaultsAt(defaults, steps.slice(0, -1)).some(({ values }) => (last === EVERY_ITEM ? values !== undefined : ownIn(values, last) !== undefined));
}

/** The marks of a value not known yet once its defaults are filled in. */
function marksFilled(marks: readonly AttributePath[], defaults: TypeDefaults | undefined): readonly AttributePath[] {
  if (defaults === undefined) return marks;

  return fewest(marks.map((path) => (!isMaybe(path) && !isExact(path) && mayBeReplaced(path, defaults) ? [...stepsOf(path), MAYBE] : path)));
}

/** `walk` is passed in because objects and their items recurse into each other. */
interface Fill {
  holder: string;
  read?: Defaults['read'];
  walk: (value: Value, declared: Type, defaults: TypeDefaults | undefined, path: AttributePath) => Value;
}

/** A missing or null optional attribute takes its default, or null if it has none. */
function attributeOf(value: Value, name: string, defaults: TypeDefaults | undefined, fill: Fill): Value {
  const data = value.data as Record<string, unknown>;
  const node = ownIn(defaults?.values, name);
  // `read` is always set when there are defaults.
  if (node && (!Object.hasOwn(data, name) || data[name] === null)) return fill.read!(node);

  if (!Object.hasOwn(data, name)) return valueOf(types.dynamic, null);

  return node ? givesWay(child(value, name)) : child(value, name);
}

/** Unknown names and missing required ones are kept as they are, so the conversion refuses them. */
function filledObject(value: Value, declared: ObjectType, defaults: TypeDefaults | undefined, fill: Fill, path: AttributePath): Value {
  const names = new Set([...Object.keys(value.data as Record<string, unknown>), ...(declared.optional ?? [])]);

  return objectOf(
    [...names].map((name) => {
      if (!Object.hasOwn(declared.attributes, name)) return [name, child(value, name)];
      return [name, fill.walk(attributeOf(value, name, defaults, fill), declared.attributes[name], ownIn(defaults?.within, name), [...path, name])];
    })
  );
}

/**
 * A set stays a set where a set or list is declared, so a set with an unknown member keeps no order. Members are filled, then unified,
 * so two that a default makes equal are kept once. Where a tuple is declared, a set becomes a tuple unless it has no order yet.
 */
function filledSequence(value: Value, declared: Type, defaults: TypeDefaults | undefined, fill: Fill, path: AttributePath): Value {
  if (declared.kind === 'tuple' && unordered(value)) return value;

  const within = (index: number) => (declared.kind === 'tuple' ? ownIn(defaults?.within, index) : defaults?.element);
  const items = (value.data as unknown[]).map((_, index) => fill.walk(child(value, index), typeAt(declared, index), within(index), [...path, index]));
  if (value.type.kind !== 'set' || declared.kind === 'tuple') return tupleOf(items);

  const held = items.map((item, index) => converted(fill.holder, item, settled(typeAt(declared, index), item.type), [...path, index]));
  const joined = unified(held.map((item) => item.type));
  return valueOf(types.set(joined), setOf(held.map((item, index) => converted(fill.holder, item, joined, [...path, index]).data)));
}

function filled(value: Value, declared: Type, defaults: TypeDefaults | undefined, fill: Fill, path: AttributePath): Value {
  if (!namesOptional(declared)) return value;
  if (isUnknown(value.data)) return unknownValue(filledType(value.type, declared), marksFilled(sensitiveOf(value), defaults));

  const isMapping = declared.kind === 'object' || declared.kind === 'map';
  if (isMapping !== isRecord(value.data) || (!isMapping && !Array.isArray(value.data))) return value;

  if (declared.kind === 'object') return filledObject(value, declared, defaults, fill, path);
  if (declared.kind === 'map')
    return objectOf(Object.keys(value.data as Record<string, unknown>).map((name) => [name, fill.walk(child(value, name), declared.element, defaults?.element, [...path, name])]));

  return filledSequence(value, declared, defaults, fill, path);
}

/** Built again from its parts, so an empty one sensitive as a whole would come out with nothing sensitive. */
function fillWith(holder: string, read: Defaults['read'] | undefined): Fill {
  const fill: Fill = {
    holder,
    read,
    walk: (value, declared, defaults, path) => toldWhole(holder, value, path, () => wholeAs(value, filled(value, declared, defaults, fill, path))),
  };
  return fill;
}

/** Fills defaults first and converts once after, so `any` is inferred from the value with its defaults in it. */
function heldAs(value: Value, type: Type, defaults: TypeDefaults | undefined, fill: Fill, path: AttributePath): Value {
  try {
    const written = fill.walk(value, type, defaults, path);
    return convertedLater(fill.holder, written, settled(required(type), laterOf(written)), path);
  } catch (error) {
    if (error instanceof Unjoinable) throw new SchemaMismatch(`${fill.holder} ${unjoined(error, mayBeSensitive(value))}`, String(path[0]));
    throw error;
  }
}

/** What declares a type: a variable takes a value, an output gives one. */
export type Holder = 'variable' | 'output';

/** Throws `SchemaMismatch` if the value does not fit the type. */
export function declaredAs(holder: Holder, name: string, value: Value, type: Type, defaults?: Defaults): Value {
  return heldAs(value, type, defaults?.tree, fillWith(`${holder} "${name}"`, defaults?.read), [name]);
}

/** What a block declares about its value. */
export interface Declared {
  type?: Type;
  defaults?: TypeDefaults;
  sensitive?: true;
}

/** A block's type, defaults and flag, as `givenTo` takes them. */
export function declaredOf(block: { valueType?: Type; defaults?: TypeDefaults; sensitive?: true }): Declared {
  return { type: block.valueType, defaults: block.defaults, sensitive: block.sensitive };
}

/** Without a declared type, the value is taken as it is. One the block marks is sensitive before its type is checked, so a mismatch shows nothing of it. */
export function givenTo(holder: Holder, name: string, value: Value, { type, defaults, sensitive }: Declared, read: Defaults['read']): Value {
  const given = allSensitiveIf(sensitive === true, value);

  return type ? declaredAs(holder, name, given, type, defaults && { tree: defaults, read }) : given;
}

/**
 * A root output is where a value leaves, so it holds a sensitive one only if marked. One that may hold one is refused at plan,
 * so the apply does not fail after it made the resources; `validate` reads no state, so it leaves that to the plan.
 */
export function outputAs(name: string, value: Value, declared: Declared, read: Defaults['read'], { root, maybe }: { root: boolean; maybe: boolean }): Value {
  const given = givenTo('output', name, value, declared, read);
  if (root && !declared.sensitive && (maybe ? mayBeSensitive(given) : isSensitive(given))) {
    const holds = isSensitive(given) ? 'holds a sensitive value' : 'may hold a sensitive value, by what the apply finds';
    throw new ExpectedError(`output "${name}" ${holds}; write sensitive = true to export it`);
  }

  return given;
}

/** Checks every default against its attribute's type, so a bad default is refused even when no value uses it. */
export function checkDefaults(holder: Holder, name: string, type: Type, defaults: Defaults, at: (node: AttributeValue, check: () => void) => void): void {
  const fill = fillWith(`${holder} "${name}"`, defaults.read);

  const visit = (declared: Type, tree: TypeDefaults): void => {
    if (tree.element) visit(typeAt(declared, 0), tree.element);
    for (const [step, within] of Object.entries(tree.within ?? {})) visit(typeAt(declared, declared.kind === 'tuple' ? Number(step) : step), within);
    for (const [attribute, node] of Object.entries(tree.values ?? {})) {
      const attributeType = typeAt(declared, attribute);
      at(node, () => heldAs(defaults.read(node), attributeType, ownIn(tree.within, attribute), fill, [attribute]));
    }
  };
  visit(type, defaults.tree);
}
