import { AttributeValue, ConfigError, Position } from '@clay/parser';

import { itemTypes } from '../values/itemTypes';
import { MAX_SIZE, megabytes, sizeOf, STATE_SIZE } from '../values/size';
import { sensitiveOf, Value } from '../values/Value';

/** What makes a value of others, which may hold one of them many times over. Any other node reads a value there is, as every instance of a block. */
const MAKERS = new Set<AttributeValue['type']>(['List', 'Map', 'For', 'Call', 'Template']);

const tooLarge = (most: number, position: Position) => new ConfigError(`This gives a value larger than ${megabytes(most)} MB`, position);

const typeSize = ({ type }: Value) => (itemTypes(type).length > 0 ? sizeOf(type) : 0);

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
