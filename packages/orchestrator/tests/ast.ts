import { AttributeValue, DataBlock, ModuleBlock, OutputBlock, Position, ResourceBlock, Step, VariableBlock } from '@clay/parser';

/** A node a test builds by hand was never written in a file, so one place stands in for all of them. */
const position: Position = { file: 'main.clay', line: 1, column: 1 };

export const str = (value: string): AttributeValue => ({ type: 'String', value, position });
/** A string is a step after a dot, a number an index; a string key in brackets is passed as { key }. */
export const steps = (...parts: (string | number | Step)[]): Step[] =>
  parts.map((part) => (typeof part === 'object' ? part : typeof part === 'number' ? { key: part } : { name: part }));

export const ref = (...parts: string[]): AttributeValue => ({ type: 'Reference', value: steps(...parts), position });

export const map = (value: Record<string, AttributeValue>): AttributeValue => ({
  type: 'Map',
  value,
  keys: Object.fromEntries(Object.keys(value).map((key) => [key, { position }])),
  position,
});

/** Each name written where the block is, as `position` stands for every place. */
const namesOf = (attributes: Record<string, AttributeValue>) => Object.fromEntries(Object.keys(attributes).map((name) => [name, position]));

export const resourceBlock = (resourceType: string, name: string, attributes: Record<string, AttributeValue> = {}): ResourceBlock => ({
  type: 'Resource',
  resourceType,
  name,
  attributes,
  names: namesOf(attributes),
  position,
});

export const dataBlock = (dataSourceType: string, name: string, attributes: Record<string, AttributeValue> = {}): DataBlock => ({
  type: 'Data',
  dataSourceType,
  name,
  attributes,
  names: namesOf(attributes),
  position,
});

export const outputBlock = (name: string, value: AttributeValue, sensitive?: true): OutputBlock => ({ type: 'Output', name, value, position, ...(sensitive && { sensitive }) });

export const variableBlock = (name: string, attributes: Record<string, AttributeValue>): VariableBlock => ({ type: 'Variable', name, attributes, position });

export const moduleBlock = (name: string, attributes: Record<string, AttributeValue>): ModuleBlock => ({ type: 'Module', name, attributes, names: namesOf(attributes), position });
