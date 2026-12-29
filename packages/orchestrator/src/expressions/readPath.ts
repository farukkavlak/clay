import { isUnknown, Type, typeAt } from '@clay/provider';
import { didYouMean, sensitiveUnder } from '@clay/core';
import { ConfigError, Position, spellSteps, Step, stepKey } from '@clay/parser';

import { article, child, unknownValue, mayBeSensitive, sensitiveOf, Value } from '../values/Value';
import { mayBeAllSensitive } from '../values/sensitive';

/** What no value of this kind answers to, whatever it holds. Undefined when the kind can take the step. */
function wrongStep(kind: Type['kind'], step: string | number): string | undefined {
  // Members are stored sorted, so an index would shift whenever another member is added.
  if (kind === 'set') return typeof step === 'string' ? `is a set and has no key ${JSON.stringify(step)}` : `is a set and has no item [${step}]: its members have no order`;
  if (kind === 'list' || kind === 'tuple') return typeof step === 'string' ? `is ${article(kind)} and has no key ${JSON.stringify(step)}` : undefined;
  if (kind === 'map' || kind === 'object') return typeof step === 'number' ? `is ${article(kind)} and has no item [${step}]` : undefined;

  return `is ${article(kind)} and cannot be read into`;
}

/** Undefined when the step finds something. */
function missingItem(value: Value, step: number): string | undefined {
  const items = (value.data as unknown[]).length;
  if (step < items) return undefined;

  // How many a list sensitive as a whole holds is sensitive too.
  return mayBeAllSensitive(value) ? `has no item [${step}]` : `has no item [${step}]: it holds ${items}`;
}

/** The key of an object type it may mean, named only where no part of what is read is sensitive; a map's keys are its data, so none is named. */
function noKey(type: Type, step: string | number, sensitive: boolean): string {
  const meant = type.kind === 'object' && !sensitive ? didYouMean(String(step), Object.keys(type.attributes)) : '';
  return `has no key ${JSON.stringify(step)}${meant}`;
}

/** Undefined when the step finds something. */
function missing(value: Value, step: string | number): string | undefined {
  if (value.data === null) return 'is null and cannot be read into';

  const { kind } = value.type;
  const wrong = wrongStep(kind, step);
  if (wrong) return wrong;

  if (kind === 'list' || kind === 'tuple') return missingItem(value, step as number);
  // Plain indexing would find inherited names like `toString`.
  return Object.hasOwn(value.data as object, step) ? undefined : noKey(value.type, step, mayBeSensitive(value));
}

/** Undefined when the type can take the step, or does not say. */
function missingIn(type: Type, step: string | number, sensitive: boolean): string | undefined {
  if (type.kind === 'dynamic') return undefined;

  const wrong = wrongStep(type.kind, step);
  if (wrong) return wrong;
  if (type.kind === 'tuple') return (step as number) < type.elements.length ? undefined : `has no item [${step}]`;
  if (type.kind === 'object') return Object.hasOwn(type.attributes, step) ? undefined : noKey(type, step, sensitive);

  return undefined;
}

export function typeInto(type: Type, steps: Step[]): Type {
  return steps.reduce((found, step) => typeAt(found, stepKey(step)), type);
}

/** An unknown of the type the remaining steps find, so the reader can still check it, and as sensitive as the part they reach. */
function laterAt(value: Value, rest: Step[]): Value {
  const sensitive = rest.reduce((paths, step) => sensitiveUnder(paths, stepKey(step)), [...sensitiveOf(value)]);

  return unknownValue(typeInto(value.type, rest), sensitive);
}

/** Refuses each step the type cannot take: a string has no key, whatever it turns out to be. */
function checkLater(value: Value, read: string, rest: Step[], position: Position): void {
  let found = value.type;
  for (const [i, step] of rest.entries()) {
    const problem = missingIn(found, stepKey(step), mayBeSensitive(value));
    if (problem) throw new ConfigError(`${read}${spellSteps(rest.slice(0, i))} ${problem}`, position);

    found = typeAt(found, stepKey(step));
  }
}

/**
 * A step that finds nothing is a configuration error, not a value to come, so it is refused at the reference.
 * Reading an unknown part, or into one, gives unknown. `target` names the value for messages.
 */
export function readPath(value: Value, target: string, path: Step[], position: Position): Value {
  let current = value;

  for (const [i, step] of path.entries()) {
    const read = `${target}${spellSteps(path.slice(0, i))}`;
    if (isUnknown(current.data)) {
      checkLater(current, read, path.slice(i), position);
      return laterAt(current, path.slice(i));
    }

    const problem = missing(current, stepKey(step));
    if (problem) throw new ConfigError(`${read} ${problem}`, position);

    current = child(current, stepKey(step));
  }

  return current;
}
