import { isUnknown, types } from '@clay/provider';
import { State } from '@clay/core';
import { AttributeValue, ConfigError, nameOf } from '@clay/parser';

import { Context } from '../keys';
import { described, hasText, neverNull, unknownValue, Value, valueOf, withSensitive } from '../values/Value';
import { wholeOf } from '../values/sensitive';
import { Evaluator, Reading } from './Evaluator';
import { joinedWithin } from './withinSize';

type TemplateNode = Extract<AttributeValue, { type: 'Template' }>;

/** A value with no name is found by where it is written. */
function spelledPart(part: AttributeValue): string {
  return nameOf(part) ?? "The value inside '${'";
}

/** Reads a string with interpolations into it. */
export class TemplateResolver {
  constructor(private readonly evaluate: Evaluator) {}

  /** A lone interpolation keeps its value and type; with any text it becomes a string, unknown if any part is, and sensitive if any part is. */
  resolveTemplate({ value: parts, position }: TemplateNode, state: State, context: Context | undefined, reading: Reading): Value {
    const [first] = parts;
    if (parts.length === 1 && typeof first !== 'string') return this.evaluate.resolveIn(first, state, context, reading);

    // Every part is resolved, so an error after an unknown part is still found.
    const texts = parts.map((part) => (typeof part === 'string' ? valueOf(types.string, part) : this.textOf(part, state, context, reading)));
    const sensitive = wholeOf(...texts);
    if (texts.some(({ data }) => isUnknown(data))) return neverNull(unknownValue(types.string, sensitive));

    const text = joinedWithin(
      texts.map(({ data }) => String(data)),
      '',
      (message) => {
        throw new ConfigError(message, position);
      }
    );
    return withSensitive(valueOf(types.string, text), sensitive);
  }

  /** Only a string, a number or a boolean can be joined; the apply checks one with no type yet. */
  private textOf(part: AttributeValue, state: State, context: Context | undefined, reading: Reading): Value {
    const read = this.evaluate.resolveIn(part, state, context, reading);
    if (read.data === null || !(hasText(read.type) || read.type.kind === 'dynamic')) throw this.unjoinable(part, described(read));

    return read;
  }

  private unjoinable(part: AttributeValue, what: string): ConfigError {
    return new ConfigError(`${spelledPart(part)} is ${what} and cannot be joined into a string`, part.position);
  }
}
