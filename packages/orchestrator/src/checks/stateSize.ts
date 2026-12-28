import { ExpectedError, Output, State } from '@clay/core';
import { DesiredResource } from '@clay/planner';

import { megabytes, sizeOf, STATE_SIZE } from '../values/size';

/** Half of what one text holds, since a character may be written escaped, and a provider may give more than its plan shows. */
const MOST = STATE_SIZE / 2;

/** How many of the largest a refusal names. */
const NAMED = 3;

type Part = readonly [name: string, size: number];

const total = (parts: readonly Part[]) => parts.reduce((sum, [, size]) => sum + size, 0);

const outputsIn = (outputs: Record<string, Output>) => Object.entries(outputs).map(([name, { value }]): Part => [`output ${name}`, sizeOf(value)]);

const partsHeld = ({ resources, deposed = {}, outputs = {} }: State): Part[] => [
  ...Object.entries(resources).map(([address, { attributes }]): Part => [address, sizeOf(attributes)]),
  ...Object.entries(deposed).flatMap(([address, objects]) => objects.map(({ attributes }): Part => [address, sizeOf(attributes)])),
  ...outputsIn(outputs),
];

const shown = (size: number) => `${Math.ceil(megabytes(size))} MB`;

function largest(parts: readonly Part[]): string {
  const named = parts
    .filter(([, size]) => megabytes(size) >= 1)
    .sort(([, one], [, other]) => other - one)
    .slice(0, NAMED)
    .map(([name, size]) => `${name} (${shown(size)})`);

  return named.length === 0 ? '' : `. The largest: ${named.join(', ')}`;
}

/**
 * Refuses a plan whose state no backend could write, before anything is made. A plan destroys every deposed object and every resource not
 * `desired`, so only these and the outputs are left. One that makes the state no larger than one
 * of `held` is let through: as the last run left it, since a plan may make again what is gone, and as refreshed, since an object may have grown.
 */
export function checkStateSize(desired: readonly Pick<DesiredResource, 'address' | 'after'>[], outputs: Record<string, Output>, held: readonly State[]): void {
  const parts = [...desired.map(({ address, after }): Part => [address.toString(), sizeOf(after)]), ...outputsIn(outputs)];
  const size = total(parts);
  if (size <= MOST || held.some((state) => size <= total(partsHeld(state)))) return;

  throw new ExpectedError(`The state would hold about ${shown(size)}, and Clay keeps at most ${shown(MOST)}${largest(parts)}`);
}
