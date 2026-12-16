import { didYouMean } from '@clay/core';

import { LocalBlock, ProviderBlock, Statement } from '../ast';
import { Attribute, Block, Header, Inside, Schema, spellHeader } from '../body';
import { checkKey } from '../checkKey';
import { ConfigError } from '../ConfigError';
import { attributesIn, attributesOnly, namesIn, refuseBlock } from './attributes';
import { checkBackendArgument, checkClayArgument, checkClayHeader, decodeClay } from './decodeClay';
import { decodeData } from './decodeData';
import { readAlias } from './providerChoice';
import { checkImportArgument, decodeImport } from './decodeImport';
import { decodeModule } from './decodeModule';
import { checkMovedArgument, decodeMoved } from './decodeMoved';
import { decodeOutput, outputRules } from './decodeOutput';
import { checkProvisionerArgument, decodeResource, lifecycleArgument } from './decodeResource';
import { checkValidationArgument, decodeValidation } from './decodeValidation';
import { checkVariableName, decodeVariable, variableRules } from './decodeVariable';
import { LabelRule, labelsOf } from './labels';
import { checkTypedBlock, typedAttribute, TypedRules } from './typedBody';

/** A kind of block: its labels, what is said where its `{` is missing, and what it means once read. */
interface Kind {
  labels: LabelRule[];
  opening: string;
  checkLabels?: (header: Header) => void;
  decode: (block: Block, labels: string[]) => Statement[];
}

function decodeProvider(block: Block, name: string): ProviderBlock {
  const { alias, ...attributes } = attributesIn(block.body);

  return { type: 'Provider', name, ...(alias && { alias: readAlias(alias) }), attributes, names: namesIn(block.body), position: block.position };
}

/** A statement for each name, so several blocks merge and a name set twice is a duplicate like any other. */
function decodeLocals(block: Block): LocalBlock[] {
  return attributesOnly(block.body).map(({ name, value, position }) => ({ type: 'Local', name, value, position }));
}

const typeAndName = (kind: string, what: string): LabelRule[] => [
  { missing: `Expect ${what} type string after '${kind}'.`, word: 'type' },
  { missing: `Expect ${what} name string after ${what} type.`, word: 'name' },
];

const named = (kind: string): LabelRule[] => [{ missing: `Expect ${kind} name string after '${kind}'.`, word: 'name' }];

/** The blocks a file takes. A Map, so `toString` is no kind. */
const KINDS = new Map<string, Kind>([
  ['resource', { labels: typeAndName('resource', 'resource'), opening: "Expect '{' after resource name.", decode: (block, labels) => [decodeResource(block, labels)] }],
  ['data', { labels: typeAndName('data', 'data source'), opening: "Expect '{' after data source name.", decode: (block, labels) => [decodeData(block, labels)] }],
  [
    'variable',
    {
      labels: named('variable'),
      opening: "Expect '{' after variable name.",
      checkLabels: ({ labels: [name] }) => checkVariableName(name),
      decode: (block, labels) => [decodeVariable(block, labels)],
    },
  ],
  ['output', { labels: named('output'), opening: "Expect '{' after output name.", decode: (block, labels) => [decodeOutput(block, labels)] }],
  ['module', { labels: named('module'), opening: "Expect '{' after module name.", decode: (block, labels) => [decodeModule(block, labels)] }],
  ['provider', { labels: named('provider'), opening: "Expect '{' after provider name.", decode: (block, [name]) => [decodeProvider(block, name)] }],
  ['locals', { labels: [], opening: "Expect '{' after 'locals'.", decode: decodeLocals }],
  ['moved', { labels: [], opening: "Expect '{' after 'moved'.", decode: (block) => [decodeMoved(block)] }],
  ['import', { labels: [], opening: "Expect '{' after 'import'.", decode: (block) => [decodeImport(block)] }],
  ['clay', { labels: [], opening: "Expect '{' after 'clay'.", decode: decodeClay }],
]);

function kindOf(header: Header): Kind {
  const kind = KINDS.get(header.name);
  if (kind === undefined) throw new ConfigError(`Unexpected token: ${header.name}${didYouMean(header.name, KINDS.keys())}`, header.position);

  return kind;
}

/** A variable's or an output's body, which takes only what its rules name. */
function typedRules({ name, labels }: Header): TypedRules | undefined {
  if (name === 'variable') return variableRules(labels[0].value);
  if (name === 'output') return outputRules(labels[0].value);

  return undefined;
}

function checkFileBlock(header: Header, opened: boolean): void {
  const kind = kindOf(header);
  labelsOf(header, kind.labels);
  kind.checkLabels?.(header);

  const extra = header.labels[kind.labels.length];
  if (extra) throw new ConfigError(kind.opening, extra.position);
  if (!opened) throw new ConfigError(kind.opening, header.open);
}

/** The type is checked once the engine knows which provisioners there are. */
function checkProvisioner({ labels, open }: Header): void {
  if (labels.length === 0) throw new ConfigError("Expect provisioner type string after 'provisioner'.", open);
  if (labels.length > 1) throw new ConfigError("Expect '{' after provisioner type.", labels[1].position);
}

/** The blocks a body takes, where it takes any but those with rules of their own. */
const INNER_BLOCKS: Readonly<Record<string, readonly string[]>> = { resource: ['lifecycle', 'provisioner'] };

/** A block one typo from one the body takes is named as such; any other is most likely an attribute whose `=` is missing. */
function refuseInner(header: Header, within: Header): never {
  const meant = didYouMean(header.name, INNER_BLOCKS[within.name] ?? []);
  if (meant) throw new ConfigError(`${spellHeader(within)} has no block "${header.name}"${meant}`, header.position);

  return refuseBlock(header);
}

/** Only a resource takes a block, one `lifecycle` and any number of `provisioner`s, only a variable its `validation`, and only `clay` its `backend`. */
function checkInnerBlock(header: Header, { block: within, before }: Inside): void {
  if (within.name === 'clay') {
    checkClayHeader(header);
    return;
  }
  if (within.name === 'resource' && header.name === 'provisioner') {
    checkProvisioner(header);
    return;
  }
  if (within.name === 'resource' && header.name === 'lifecycle' && header.labels.length === 0) {
    if (before.some((item) => item.type === 'Block' && item.name === 'lifecycle')) throw new ConfigError(`${spellHeader(within)} has two lifecycle blocks`, header.position);
    return;
  }

  const rules = typedRules(within);
  if (rules) checkTypedBlock(header, rules);
  else refuseInner(header, within);
}

/** Each name once in a body; the locals of a module are named once across every block, which is checked as each is read. */
function checkNew({ name, position }: Attribute, { block, before }: Inside): void {
  if (block.name === 'locals') return;

  checkKey(Object.fromEntries(attributesOnly(before).map((item) => [item.name, true])), { value: name, position });
}

function checkTypedArgument(attribute: Attribute, block: Header): void {
  const rules = typedRules(block);
  if (rules) typedAttribute(attribute, rules);
}

/** How each kind of block checks an argument as it is read; one not here takes any. */
const ARGUMENTS = new Map<string, (attribute: Attribute, block: Header) => void>([
  ['clay', checkClayArgument],
  ['backend', checkBackendArgument],
  ['lifecycle', lifecycleArgument],
  ['provisioner', checkProvisionerArgument],
  ['moved', checkMovedArgument],
  ['import', checkImportArgument],
  ['variable', checkTypedArgument],
  ['validation', checkValidationArgument],
  ['output', checkTypedArgument],
]);

/** What each kind of block takes, checked as each part of it is read. */
export const SCHEMA: Schema = {
  header(header, opened, inside) {
    if (inside === undefined) checkFileBlock(header, opened);
    else checkInnerBlock(header, inside);
  },

  attribute(attribute, inside) {
    checkNew(attribute, inside);
    ARGUMENTS.get(inside.block.name)?.(attribute, inside.block);
  },

  takesDottedKeys(attribute, { block }) {
    return block.name === 'module' && attribute === 'providers';
  },

  closed(block, { block: within }) {
    if (block.name === 'validation') decodeValidation(block, within.labels[0].value);
  },
};

/** What a block the schema has checked means, read as soon as its body closes. */
export function decodeBlock(block: Block): Statement[] {
  return kindOf(block).decode(
    block,
    block.labels.map((label) => label.value)
  );
}
