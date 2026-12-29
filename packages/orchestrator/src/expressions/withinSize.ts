import { AttributeValue, ConfigError, Position } from '@clay/parser';

import { MAX_SIZE, megabytes, sizeOf, STATE_SIZE } from '../values/size';
import { hasText, sensitiveOf, Value } from '../values/Value';

/** What makes a value of others, which may hold one of them many times over. Any other node reads a value there is, as every instance of a block. */
const MAKERS = new Set<AttributeValue['type']>(['List', 'Map', 'For', 'Call', 'Template']);

const givesLarger = (most: number) => `This gives a value larger than ${megabytes(most)} MB`;

const tooLarge = (most: number, position: Position) => new ConfigError(givesLarger(most), position);

/** Joins `texts`, or calls `refuse` where they are too large together: measured first, since Node throws on a text longer than it holds. */
export function joinedWithin(texts: readonly string[], between: string, refuse: (message: string) => never): string {
  const size = texts.reduce((sum, text) => sum + text.length, between.length * (texts.length - 1));
  if (size > MAX_SIZE) refuse(givesLarger(MAX_SIZE));

  return texts.join(between);
}

const typeSize = ({ type }: Value) => (hasText(type) || type.kind === 'dynamic' ? 0 : sizeOf(type));

/** The type is measured too, since it is as large where the value is not known yet. */
export function withinSize(node: AttributeValue, value: Value): Value {
  const most = MAKERS.has(node.type) ? MAX_SIZE : STATE_SIZE;
  if (sizeOf(value.data) > most || typeSize(value) > most) throw tooLarge(most, node.position);

  return value;
}

/** Resolves the items of what `node` makes, and stops where they are too large together, before their marks are copied into one. */
export function gathered<T>(node: AttributeValue, items: readonly T[], resolve: (item: T) => Value): Value[] {
  let data = 0;
  let types = 0;

  return items.map((item) => {
    const value = resolve(item);
    data += sizeOf(value.data) + (value.marks ? sizeOf(sensitiveOf(value)) : 0);
    types += typeSize(value);
    if (data > MAX_SIZE || types > MAX_SIZE) throw tooLarge(MAX_SIZE, node.position);

    return value;
  });
}
