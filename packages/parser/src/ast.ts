import { ExactNumber, Type } from '@clay/provider';
import { Address, InstanceKey, ModuleAddress, spellKey } from '@clay/core';
import { Position } from './Position';

interface Node {
  position: Position;
}

/** A label is written in quotes, and `position` is at its quote. */
export interface Label {
  value: string;
  position: Position;
}

/** `index` is read where the reference is, and `spelled` is how it was written. */
export type Step = { name: string } | { key: string | number } | { index: AttributeValue; spelled: string };

export type ReferenceNode = Node & { type: 'Reference'; value: Step[] };

export type CallNode = Node & { type: 'Call'; name: string; args: AttributeValue[] };

/** Steps into a value that is not a reference: `tolist(x)[0]`, `[1, 2][0]`, `{ a = 1 }.a`. */
export type IndexNode = Node & { type: 'Index'; value: AttributeValue; path: Step[] };

/** A name bound by a `for`, then the steps after it. */
export type BoundNode = Node & { type: 'Bound'; value: Step[] };

/**
 * `[for key, value in collection : body]`, or `{for … : key => body}` for an object.
 * With `grouped` (`body...`), the values of one key are collected into a tuple. With `condition` (`if …`), only the items it is true for.
 * With `splat`, it was written `collection[*].steps`, and each item is named as it is written.
 */
export type ForNode = Node & {
  type: 'For';
  keyName?: string;
  valueName: string;
  collection: AttributeValue;
  key?: AttributeValue;
  body: AttributeValue;
  grouped?: true;
  condition?: AttributeValue;
  splat?: true;
};

export type TemplatePart = string | AttributeValue;

export type BinaryOperator = '==' | '!=' | '&&' | '||' | '<' | '>' | '<=' | '>=' | '+' | '-' | '*' | '/' | '%';

/** At the start of `left`, so a message about the whole value points where it begins. */
export type BinaryNode = Node & { type: 'Binary'; operator: BinaryOperator; operatorPosition: Position; left: AttributeValue; right: AttributeValue };

export type NotNode = Node & { type: 'Not'; value: AttributeValue };

export type NegateNode = Node & { type: 'Negate'; value: AttributeValue };

/** `condition ? whenTrue : whenFalse`, at the start of the condition. */
export type ConditionalNode = Node & { type: 'Conditional'; condition: AttributeValue; whenTrue: AttributeValue; whenFalse: AttributeValue };

export type AttributeValue =
  | (Node & { type: 'String'; value: string })
  | (Node & { type: 'Template'; value: TemplatePart[] })
  | (Node & { type: 'Number'; value: ExactNumber })
  | (Node & { type: 'Boolean'; value: boolean })
  | (Node & { type: 'Null' })
  | ReferenceNode
  | CallNode
  | IndexNode
  | BoundNode
  | ForNode
  | BinaryNode
  | NotNode
  | NegateNode
  | ConditionalNode
  | (Node & { type: 'List'; value: AttributeValue[] })
  | (Node & { type: 'Map'; value: Record<string, AttributeValue>; keys: Record<string, MapKey> });

/** Where a map key is written, at its quote where it has one. */
export interface MapKey {
  position: Position;
  quoted?: true;
  /** The two names of a dotted key. */
  names?: readonly [string, string];
}

/** An attribute, then the keys and indexes below it, as written in `ignore_changes`. */
export interface IgnoredPath {
  path: (string | number)[];
  position: Position;
}

/** What a `lifecycle` block inside a resource sets. */
export interface Lifecycle extends Node {
  /** Refuses a plan that deletes or replaces the resource. */
  preventDestroy?: boolean;
  /** A replace makes the new object first and destroys the old one after what depends on it is updated. */
  createBeforeDestroy?: boolean;
  /** What a change in the configuration does not plan: these paths, or every attribute. */
  ignoreChanges?: 'all' | IgnoredPath[];
}

/** A step run on the object a resource block makes, once it is made, or before it is destroyed. */
export interface ProvisionerBlock extends Node {
  /** As its label names it, at the label. */
  provisionerType: Label;
  /** Where it is set; `destroy` runs it before the object is destroyed, where `create` runs it once the object is made. */
  when?: 'create' | 'destroy';
  /** Where it is set; `continue` goes on past a command that fails, where `fail` stops, tainting an object just made or keeping one about to be destroyed. */
  onFailure?: 'continue' | 'fail';
  attributes: Record<string, AttributeValue>;
}

/** `local` or `local.west`: the provider instance that handles a block's objects. */
export interface ProviderChoice extends Node {
  name: string;
  alias?: string;
}

export interface ResourceBlock extends Node {
  type: 'Resource';
  resourceType: string;
  name: string;
  /** Read by the engine, never sent to the provider. Left out for the default instance. */
  provider?: ProviderChoice;
  /** Read by the engine, never sent to the provider. */
  count?: AttributeValue;
  /** Read by the engine, never sent to the provider. */
  forEach?: AttributeValue;
  /** What the block waits for though it reads nothing of it. */
  dependsOn?: ReferenceNode[];
  lifecycle?: Lifecycle;
  /** In the order written, which is the order they run in. */
  provisioners?: ProvisionerBlock[];
  attributes: Record<string, AttributeValue>;
}

export interface VariableBlock extends Node {
  type: 'Variable';
  name: string;
  attributes: Record<string, AttributeValue>;
  /** Without one, a value is taken as it is. */
  valueType?: Type;
  defaults?: TypeDefaults;
  /** Every value the variable takes is sensitive. */
  sensitive?: true;
  validations?: Validation[];
}

/** A rule the variable's value must meet; the condition reads the variable. */
export interface Validation {
  condition: AttributeValue;
  errorMessage: AttributeValue;
  position: Position;
}

/** The defaults of `optional(type, default)`, nested the way the type is. */
export interface TypeDefaults {
  /** By attribute name, at this level. */
  values?: Record<string, AttributeValue>;
  /** Defaults for a list's, set's or map's element. */
  element?: TypeDefaults;
  /** A tuple's items by position, or an object's attributes by name. */
  within?: Record<string, TypeDefaults>;
}

export interface OutputBlock extends Node {
  type: 'Output';
  name: string;
  value: AttributeValue;
  /** Without one, a value is taken as it is. */
  valueType?: Type;
  defaults?: TypeDefaults;
  /** A root output's value is hidden wherever it would be printed. */
  sensitive?: true;
  /** What the output waits for though it reads nothing of it. */
  dependsOn?: ReferenceNode[];
}

export interface DataBlock extends Node {
  type: 'Data';
  dataSourceType: string;
  name: string;
  /** Read by the engine, never sent to the provider. Left out for the default instance. */
  provider?: ProviderChoice;
  /** Read by the engine, never sent to the provider. */
  count?: AttributeValue;
  /** Read by the engine, never sent to the provider. */
  forEach?: AttributeValue;
  /** What the block waits for though it reads nothing of it. */
  dependsOn?: ReferenceNode[];
  attributes: Record<string, AttributeValue>;
}

export interface ModuleBlock extends Node {
  type: 'Module';
  name: string;
  /** Read by the engine, never passed as an input. */
  count?: AttributeValue;
  /** Read by the engine, never passed as an input. */
  forEach?: AttributeValue;
  /** What every block in the module waits for. */
  dependsOn?: ReferenceNode[];
  /** The caller's instance each provider in the module takes in place of its default one. */
  providers?: ProviderPass[];
  attributes: Record<string, AttributeValue>;
}

/** `name = to` or `name.alias = to` in a module call's `providers`, placed at the key. */
export interface ProviderPass extends Node {
  name: string;
  alias?: string;
  to: ProviderChoice;
}

/** How the provider `name` is configured; its arguments are checked against the provider's schema for them. */
export interface ProviderBlock extends Node {
  type: 'Provider';
  name: string;
  /** Read by the engine, never sent to the provider. Left out on the default instance. */
  alias?: Label;
  attributes: Record<string, AttributeValue>;
}

/** One name of a `locals` block, so the names of several blocks are told apart like any other statements. */
export interface LocalBlock extends Node {
  type: 'Local';
  name: string;
  value: AttributeValue;
}

/**
 * The state of `from` is now that of `to`, both in the module that declares it.
 * With no key on either side, every instance of the resource or the module call moves, each to the same key.
 */
export type MovedBlock = Node & { type: 'Moved' } & ({ kind: 'resource'; from: Address; to: Address } | { kind: 'module'; from: ModuleAddress; to: ModuleAddress });

/** `[each.key]`: read for each item of a for_each, from `each` alone. `part` is the module call it keys, counted from the root, or the resource past the last. */
export interface ImportKey {
  part: number;
  value: AttributeValue;
  spelled: string;
}

/**
 * The real object `id` names becomes `to`, unless the state already holds `to`. `id` is read at plan, as the walk reaches `to`.
 * With `forEach`, once for each item; `to` then has no key at a part one of `keys` reads.
 */
export interface ImportBlock extends Node {
  type: 'Import';
  to: Address;
  keys: ImportKey[];
  forEach?: AttributeValue;
  id: AttributeValue;
}

/** `to` as written, a key read from `each` as it is spelled. */
function spellImportTo({ to, keys }: ImportBlock): string {
  const keyAt = (part: number, written: InstanceKey | undefined) => {
    const read = keys.find((key) => key.part === part);
    return read ? `[${read.spelled}]` : spellKey(written);
  };
  const modules = to.module.path.map(({ name, key }, part) => `module.${name}${keyAt(part, key)}.`).join('');

  return `${modules}${to.resourceType}.${to.name}${keyAt(to.module.path.length, to.key)}`;
}

/** Where the state lives, from the `clay` block of the root module. */
export interface BackendBlock extends Node {
  type: 'Backend';
  /** The provider whose store it is, where a provider's. */
  provider?: Label;
  /** As its last label names it, at the label. */
  backendType: Label;
  attributes: Record<string, AttributeValue>;
}

/** A provider that comes from a package, each as written. */
export interface NamedPackage {
  provider: Label;
  package: Label;
}

/** `providers` of the `clay` block of the root module. */
export interface ProvidersArgument extends Node {
  type: 'Providers';
  packages: NamedPackage[];
}

export type Statement =
  | ResourceBlock
  | VariableBlock
  | OutputBlock
  | DataBlock
  | ModuleBlock
  | ProviderBlock
  | LocalBlock
  | MovedBlock
  | ImportBlock
  | BackendBlock
  | ProvidersArgument;
export type Program = Statement[];

/** A provider block, or the instance it configures. */
export function spellProvider(name: string, alias: string | undefined): string {
  return alias === undefined ? `provider "${name}"` : `provider "${name}" alias "${alias}"`;
}

/** `backend "local"`, or `backend "aws" "s3"` for a provider's store. */
export function spellBackend({ provider, backendType }: Pick<BackendBlock, 'provider' | 'backendType'>): string {
  return provider === undefined ? `backend "${backendType.value}"` : `backend "${provider.value}" "${backendType.value}"`;
}

/** `resource "local_file" "a"`, `module "m"`, `moved from local_file.a`, `import to local_file.a`. */
export function spell(statement: Statement): string {
  if (statement.type === 'Resource') return `resource "${statement.resourceType}" "${statement.name}"`;
  if (statement.type === 'Data') return `data "${statement.dataSourceType}" "${statement.name}"`;
  if (statement.type === 'Moved') return `moved from ${statement.from}`;
  if (statement.type === 'Import') return `import to ${spellImportTo(statement)}`;
  if (statement.type === 'Backend') return 'a backend';
  if (statement.type === 'Providers') return 'providers of clay';
  if (statement.type === 'Provider') return spellProvider(statement.name, statement.alias?.value);
  return `${statement.type.toLowerCase()} "${statement.name}"`;
}

/** What a reference or a value read into reads in the brackets of its steps. */
function indexesIn(steps: Step[]): AttributeValue[] {
  return steps.flatMap((step) => ('index' in step ? [step.index] : []));
}

function operandsIn(value: AttributeValue): AttributeValue[] {
  if (value.type === 'Binary') return [value.left, value.right];
  if (value.type === 'Not' || value.type === 'Negate') return [value.value];
  if (value.type === 'Conditional') return [value.condition, value.whenTrue, value.whenFalse];

  return [];
}

/** Direct children only. */
function valuesIn(value: AttributeValue): AttributeValue[] {
  if (value.type === 'List') return value.value;
  if (value.type === 'Call') return value.args;
  if (value.type === 'Index') return [value.value, ...indexesIn(value.path)];
  if (value.type === 'Reference' || value.type === 'Bound') return indexesIn(value.value);
  if (value.type === 'For') return [value.collection, value.key, value.body, value.condition].filter((part) => part !== undefined);
  if (value.type === 'Map') return Object.values(value.value);
  if (value.type === 'Template') return value.value.filter((part) => typeof part !== 'string');

  return operandsIn(value);
}

/** At any depth, an outer call before those in its arguments. */
export function namedIn(value: AttributeValue): (ReferenceNode | CallNode)[] {
  const inside = valuesIn(value).flatMap((item) => namedIn(item));

  return value.type === 'Reference' || value.type === 'Call' ? [value, ...inside] : inside;
}

export function callsIn(value: AttributeValue): CallNode[] {
  return namedIn(value).filter((node) => node.type === 'Call');
}
