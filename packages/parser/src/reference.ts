import { ExpectedError, jsonText, spelledAsName } from '@clay/core';

import type { AttributeValue, BoundNode, CallNode, ReferenceNode, Step } from './ast';
import { ConfigError } from './ConfigError';
import { Position } from './Position';

/** An index read from a value has no key yet, so it is spelled, which no name or number can be. */
export function stepKey(step: Step): string | number {
  if ('name' in step) return step.name;

  return 'key' in step ? step.key : `[${step.spelled}]`;
}

export interface VariableReference {
  kind: 'variable';
  name: string;
  path: Step[];
}

export interface LocalReference {
  kind: 'local';
  name: string;
  path: Step[];
}

/** As a resource reference: the first step may be an instance key or an attribute, and with neither it reads the whole data source. */
export interface DataReference {
  kind: 'data';
  type: string;
  name: string;
  path: Step[];
}

/** Whether the first step is an instance key or an output depends on the module call, which only the engine knows. With no output, it reads the whole instance, or with no step at all, every instance its count or for_each makes. */
export interface ModuleOutputReference {
  kind: 'module';
  module: string;
  path: Step[];
}

/** Whether the first step is an instance key or an attribute depends on the block, which only the engine knows. With no attribute, it reads the whole instance. */
export interface ResourceReference {
  kind: 'resource';
  type: string;
  name: string;
  path: Step[];
}

export interface CountReference {
  kind: 'count';
  path: Step[];
}

export interface EachReference {
  kind: 'each';
  name: 'key' | 'value';
  path: Step[];
}

export interface PathReference {
  kind: 'path';
  name: 'module' | 'root';
  path: Step[];
}

export interface ClayReference {
  kind: 'clay';
  name: 'workspace';
  path: Step[];
}

/** The object a provisioner runs on. With no attribute, it reads the whole object. */
export interface SelfReference {
  kind: 'self';
  path: Step[];
}

export type ParsedReference =
  | VariableReference
  | LocalReference
  | DataReference
  | ModuleOutputReference
  | ResourceReference
  | CountReference
  | EachReference
  | PathReference
  | ClayReference
  | SelfReference;

/** A key is spelled in brackets as an address spells it, since under for_each only that form names an instance. */
function spellStep(part: Step, first: boolean): string {
  if ('index' in part) return `[${part.spelled}]`;
  if ('key' in part) return `[${jsonText(part.key)}]`;

  return first ? part.name : `.${part.name}`;
}

/** `var.names[0]`, `local_file.a.tags["a.b"]`. */
export function spellReference(parts: Step[]): string {
  return parts.map((part, i) => spellStep(part, i === 0)).join('');
}

/** `.tags["a.b"][0]`. */
export function spellSteps(steps: Step[]): string {
  return steps.map((step) => spellStep(step, false)).join('');
}

/** Without a position, the engine adds one where the value was read. */
function refuse(message: string, position?: Position): never {
  throw position ? new ConfigError(message, position) : new ExpectedError(message);
}

/** The step as a name; an index, or a key not spelled as a name, is refused. */
export function stepName(step: Step, reference: string, position?: Position): string {
  const name = stepKey(step);
  if (typeof name === 'number' || 'index' in step) refuse(`Reference "${reference}" has an index where it needs a name`, position);
  if (!spelledAsName(name)) refuse(`Reference "${reference}" has ${JSON.stringify(name)} where it needs a name`, position);

  return name;
}

/** The target's parts must be names, since scope keys join them with dots; the rest is the path into its value. */
function split(parts: Step[], count: number, position?: Position): { names: string[]; path: Step[] } {
  const spelled = spellReference(parts);

  return { names: parts.slice(0, count).map((part) => stepName(part, spelled, position)), path: parts.slice(count) };
}

function variableReference(parts: Step[], position?: Position): VariableReference {
  if (parts.length < 2) refuse(`Variable reference must include a name: ${spellReference(parts)}`, position);
  const { names, path } = split(parts, 2, position);

  return { kind: 'variable', name: names[1], path };
}

function localReference(parts: Step[], position?: Position): LocalReference {
  if (parts.length < 2) refuse(`Reference "${spellReference(parts)}" names nothing: a local is read by its name, as in local.name`, position);
  const { names, path } = split(parts, 2, position);

  return { kind: 'local', name: names[1], path };
}

function dataReference(parts: Step[], position?: Position): DataReference {
  if (parts.length < 3) refuse(`Reference "${spellReference(parts)}" names nothing: a data source is read as data, its type and its name, as in data.local_file.a`, position);
  const { names, path } = split(parts, 3, position);

  return { kind: 'data', type: names[1], name: names[2], path };
}

function moduleOutputReference(parts: Step[], position?: Position): ModuleOutputReference {
  if (parts.length < 2) refuse(`Reference "${spellReference(parts)}" names nothing: a module is read by its name, as in module.web`, position);
  const { names, path } = split(parts, 2, position);

  return { kind: 'module', module: names[1], path };
}

function resourceReference(parts: Step[], position?: Position): ResourceReference {
  if (parts.length < 2) refuse(`Reference "${spellReference(parts)}" names nothing: a resource is read as its type and its name, as in local_file.a`, position);
  const { names, path } = split(parts, 2, position);

  return { kind: 'resource', type: names[0], name: names[1], path };
}

function countReference(parts: Step[], position?: Position): CountReference {
  const { names, path } = split(parts, 2, position);
  if (names[1] !== 'index') refuse(`Reference "${spellReference(parts)}" names nothing: count.index is the index of an instance`, position);

  return { kind: 'count', path };
}

function eachReference(parts: Step[], position?: Position): EachReference {
  const { names, path } = split(parts, 2, position);
  const [, name] = names;
  if (name !== 'key' && name !== 'value') refuse(`Reference "${spellReference(parts)}" names nothing: each.key and each.value are the key and value of an instance`, position);

  return { kind: 'each', name, path };
}

function pathReference(parts: Step[], position?: Position): PathReference {
  const { names, path } = split(parts, 2, position);
  const [, name] = names;
  if (name !== 'module' && name !== 'root')
    refuse(`Reference "${spellReference(parts)}" names nothing: path.module and path.root are the directories of a module and of the root`, position);

  return { kind: 'path', name, path };
}

function clayReference(parts: Step[], position?: Position): ClayReference {
  const { names, path } = split(parts, 2, position);
  const [, name] = names;
  if (name !== 'workspace') refuse(`Reference "${spellReference(parts)}" names nothing: clay.workspace is the name of the workspace a command runs on`, position);

  return { kind: 'clay', name, path };
}

const READERS = new Map<unknown, (parts: Step[], position?: Position) => ParsedReference>([
  ['var', variableReference],
  ['local', localReference],
  ['data', dataReference],
  ['module', moduleOutputReference],
  ['count', countReference],
  ['each', eachReference],
  ['path', pathReference],
  ['clay', clayReference],
  ['self', (parts) => ({ kind: 'self', path: parts.slice(1) })],
]);

/** Splits a reference into its target and the path into the target's value. */
export function parseReference(parts: Step[], position?: Position): ParsedReference {
  const read = parts.length === 0 ? undefined : READERS.get(stepKey(parts[0]));

  return (read ?? resourceReference)(parts, position);
}

/** For messages: `var.names[0]`, `length(...)`. */
export function spellNamed(node: ReferenceNode | CallNode | BoundNode): string {
  return node.type === 'Call' ? `${node.name}(...)` : spellReference(node.value);
}

function isNamed(value: AttributeValue): value is ReferenceNode | CallNode | BoundNode {
  return value.type === 'Reference' || value.type === 'Call' || value.type === 'Bound';
}

/** How a value with a name is spelled, with the steps read into it; none for one without. */
export function nameOf(value: AttributeValue): string | undefined {
  if (value.type === 'Index') return isNamed(value.value) ? `${spellNamed(value.value)}${spellSteps(value.path)}` : undefined;

  return isNamed(value) ? spellNamed(value) : undefined;
}

/** For messages: an index with no name is `...`, and the error points where it is written. */
export function spellIndex(value: AttributeValue): string {
  return nameOf(value) ?? '...';
}
