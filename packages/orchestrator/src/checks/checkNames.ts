import { didYouMean } from '@clay/core';
import { Schema } from '@clay/provider';
import { ARGUMENTS_BESIDE, ConfigError, DataBlock, Position, ProviderBlock, ProvisionerBlock, ResourceBlock, spell } from '@clay/parser';

import { nameProblem, namesOf } from '../values/conformValues';
import { Context } from '../keys';
import { withPlace } from '../place';

type Block = ResourceBlock | DataBlock | ProviderBlock;

function typeOf(block: Block): string {
  if (block.type === 'Provider') return spell(block);
  return block.type === 'Resource' ? block.resourceType : block.dataSourceType;
}

/** A computed-only value set in the configuration would show in the plan and never be applied. A `null` sets nothing. */
function computedSet(block: Block, schema: Schema): { message: string; position: Position } | undefined {
  for (const [name, value] of Object.entries(block.attributes)) {
    const { computed, optional } = schema[name];
    if (value.type !== 'Null' && computed && !optional) return { message: `${name} is computed by ${typeOf(block)} and cannot be set`, position: block.names[name] };
  }

  return undefined;
}

/** An ignored path starts at an attribute the type has. */
function ignoredProblem(block: Block, schema: Schema): { message: string; position: Position } | undefined {
  const ignore = block.type === 'Resource' ? block.lifecycle?.ignoreChanges : undefined;
  if (ignore === undefined || ignore === 'all') return undefined;

  const unknown = ignore.find(({ path }) => !Object.hasOwn(schema, path[0]));
  if (unknown)
    return {
      message: `ignore_changes names "${unknown.path[0]}", which ${typeOf(block)} does not have${didYouMean(String(unknown.path[0]), Object.keys(schema))}`,
      position: unknown.position,
    };

  const inSet = ignore.find(({ path }) => path.length > 1 && schema[path[0]].type.kind === 'set');
  return inSet && { message: `ignore_changes cannot reach into "${inSet.path[0]}", a set: its items have no place to name`, position: inSet.position };
}

/** A wrong name is reported at its position, a missing one at the block. */
function problemIn(block: Block, schema: Schema): { message: string; position: Position } | undefined {
  const names = namesOf(schema);
  const named = nameProblem(typeOf(block), { ...names, settable: [...names.settable, ...ARGUMENTS_BESIDE[block.type]] }, Object.keys(block.attributes));
  if (named?.set !== undefined) return { message: named.message, position: block.names[named.set] };

  return computedSet(block, schema) ?? ignoredProblem(block, schema) ?? (named && { message: named.message, position: block.position });
}

/** Runs before any value is resolved, once per block, so a block with no instance is checked too. */
export function checkNames(block: Block, schema: Schema, address: Context): void {
  const problem = problemIn(block, schema);
  if (problem) throw withPlace(new ConfigError(problem.message, problem.position), problem.position, spell(block), address);
}

/** A provisioner takes only what its schema names, and needs what it requires; `within` is the resource block it is written in. */
export function checkProvisionerNames({ provisionerType, attributes, names, position }: ProvisionerBlock, schema: Schema, within: ResourceBlock, address: Context): void {
  const named = nameProblem(provisionerType.value, namesOf(schema), Object.keys(attributes));
  if (!named) return;

  const at = named.set === undefined ? position : names[named.set];
  throw withPlace(new ConfigError(named.message, at), at, spell(within), address);
}
