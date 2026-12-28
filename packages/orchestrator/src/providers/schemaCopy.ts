import { isRecord, MAX_NESTING } from '@clay/provider';
import { askOutsideNow, ExpectedError, OutsideError } from '@clay/core';

import { copied, Room } from './answer';

/** What a type MAX_NESTING levels deep takes: an object type is a record in a record, and the type inside the last level is one more. */
const TYPE_LEVELS = 2 * MAX_NESTING + 1;

type Bug = (problem: string, cause?: unknown) => Error;

/** What is read of `what`, as reading it may run the provider's code. */
function readOf<T>(bug: Bug, what: string, read: () => T): T {
  try {
    return askOutsideNow(read);
  } catch (error) {
    if (!(error instanceof OutsideError)) throw error;
    throw bug(`${what} that cannot be read`, error);
  }
}

function definitionOf(bug: Bug, room: Room, name: string, given: unknown): Record<string, unknown> {
  const definition = readOf(bug, `${name} a definition`, () => (isRecord(given) ? { given, parts: Object.keys(given) } : undefined));
  if (definition === undefined) throw bug(`${name} no definition`);

  const parts = definition.parts.map((part) => {
    const copy = copied(() => definition.given[part], room, part === 'type' ? TYPE_LEVELS : MAX_NESTING);
    if ('why' in copy) throw bug(`${name} a ${part} that ${copy.why}`);
    return [part, copy.value];
  });
  return Object.fromEntries(parts) as Record<string, unknown>;
}

/** A schema's definitions, copied, so nothing after it reads the provider's own object. What each part holds is not checked yet. */
export function schemaCopy(named: string, owner: string, given: unknown): Record<string, Record<string, unknown>> {
  const bug: Bug = (problem, cause) => new ExpectedError(`${named} gives ${problem}, which is a bug in the ${owner}`, { cause });

  const schema = readOf(bug, 'a schema', () => (isRecord(given) ? { given, names: Object.keys(given) } : undefined));
  if (schema === undefined) throw bug('no schema');

  const room = new Room();
  return Object.fromEntries(
    schema.names.map((name) => [
      name,
      definitionOf(
        bug,
        room,
        name,
        readOf(bug, `${name} a definition`, () => schema.given[name])
      ),
    ])
  );
}
