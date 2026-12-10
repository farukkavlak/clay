import { samePaths } from '@clay/provider';
import { Address, Resource, State } from '@clay/core';
import { isDeepStrictEqual } from 'node:util';

import { calculateDiff } from './diff';
import { DesiredResource, PlanAction } from './Plan';

/** The provider instance its block names, left out for the default one. */
function aliasOf({ alias }: DesiredResource): Pick<PlanAction, 'alias'> {
  return alias === undefined ? {} : { alias };
}

function marked({ sensitive }: DesiredResource): Pick<PlanAction, 'sensitive'> {
  return sensitive.length > 0 ? { sensitive } : {};
}

function ignoring({ ignored }: DesiredResource): Pick<PlanAction, 'ignored'> {
  return ignored && ignored.length > 0 ? { ignored } : {};
}

function prevents({ preventDestroy }: DesiredResource): boolean {
  return preventDestroy === true;
}

function protectedBy(desired: DesiredResource): Pick<PlanAction, 'preventDestroy'> {
  return prevents(desired) ? { preventDestroy: true } : {};
}

function replacing({ replace, createBeforeDestroy, forcedBy }: DesiredResource): Pick<PlanAction, 'createBeforeDestroy' | 'forcedBy'> {
  if (!replace) return {};

  return { ...(createBeforeDestroy && { createBeforeDestroy: true as const }), ...(forcedBy && { forcedBy }) };
}

/** What an update or a replace holds of its resource beside the values. */
function carriedOver(desired: DesiredResource): Pick<PlanAction, 'sensitive' | 'preventDestroy' | 'ignored' | 'createBeforeDestroy' | 'forcedBy'> {
  return { ...marked(desired), ...protectedBy(desired), ...ignoring(desired), ...replacing(desired) };
}

/** What state keeps beside the values that a no-op changes: which parts are sensitive, whether a destroy is prevented and what runs before it. */
function keptChanges(desired: DesiredResource, current: Resource): Pick<PlanAction, 'marksChange' | 'protectionChange' | 'provisionersChange'> {
  return {
    ...(!samePaths(current.sensitive ?? [], desired.sensitive) && { marksChange: true }),
    ...(prevents(desired) !== (current.preventDestroy === true) && { protectionChange: true }),
    ...(!isDeepStrictEqual(current.destroyProvisioners ?? [], desired.destroyProvisioners ?? []) && { provisionersChange: true }),
  };
}

/** Where the state held what is now at an address, if a move took it there. */
export type MovedFrom = (address: string) => string | undefined;

/** The id the object at an address was imported by, if this plan imported it. */
export type ImportedFrom = (address: string) => string | undefined;

/** How an existing object came to its address in this plan: a move, an import, or neither. */
type Origin = Pick<PlanAction, 'movedFrom' | 'importedFrom'>;

function originOf(key: string, movedFrom?: MovedFrom, importedFrom?: ImportedFrom): Origin {
  const moved = movedFrom?.(key);
  const imported = importedFrom?.(key);

  return { ...(moved && { movedFrom: moved }), ...(imported && { importedFrom: imported }) };
}

function createOf(desired: DesiredResource): PlanAction {
  return {
    type: 'CREATE',
    ...desired.address.fields(),
    ...aliasOf(desired),
    planned: desired.attributes,
    after: desired.after,
    ...marked(desired),
    ...protectedBy(desired),
    dependencies: desired.dependencies,
  };
}

function changeOf(desired: DesiredResource, current: Resource, origin: Origin): PlanAction {
  const changes = calculateDiff(current.attributes, desired.after);

  if (!changes && !desired.replace)
    return {
      type: 'NO_OP',
      ...desired.address.fields(),
      ...aliasOf(desired),
      ...origin,
      ...marked(desired),
      ...protectedBy(desired),
      ...keptChanges(desired, current),
      dependencies: desired.dependencies,
    };

  return {
    type: desired.replace ? 'REPLACE' : 'UPDATE',
    ...desired.address.fields(),
    ...aliasOf(desired),
    ...origin,
    planned: desired.attributes,
    after: desired.after,
    ...carriedOver(desired),
    changes: changes ?? {},
    dependencies: desired.dependencies,
  };
}

function deleteOf(resource: Resource, moved: string | undefined): PlanAction {
  return { type: 'DELETE', ...Address.of(resource).fields(), ...(moved && { movedFrom: moved }) };
}

/** `currentState` already has every move and import applied, each of which `movedFrom` or `importedFrom` knows. */
export function plan(desiredResources: DesiredResource[], currentState: State, movedFrom?: MovedFrom, importedFrom?: ImportedFrom): PlanAction[] {
  const current = new Map<string, Resource>(Object.entries(currentState.resources));
  const desired = new Map(desiredResources.map((resource) => [resource.address.toString(), resource]));

  const configured = [...desired].map(([key, resource]) => {
    const held = current.get(key);
    return held === undefined ? createOf(resource) : changeOf(resource, held, originOf(key, movedFrom, importedFrom));
  });
  const deleted = [...current].filter(([key]) => !desired.has(key)).map(([key, resource]) => deleteOf(resource, movedFrom?.(key)));
  // Whether or not the resource they were left by is still there. The move of that resource takes them with it.
  const deposed = Object.keys(currentState.deposed ?? {}).map((address): PlanAction => ({ type: 'DELETE', deposed: true, ...Address.parse(address).fields() }));

  return [...configured, ...deleted, ...deposed];
}
