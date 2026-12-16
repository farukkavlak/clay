import { AttributeValue, MetaArguments } from '../ast';
import { Header, spellHeader } from '../body';
import { ConfigError } from '../ConfigError';
import { Position } from '../Position';
import { dependsOnOf } from './dependsOn';

/** Reserved by a module call, so no module input may use them. */
export const CALL_ARGUMENTS: readonly string[] = ['count', 'for_each', 'depends_on', 'providers'];

/** What a block of each type takes beside what its provider or its module does, which a name neither takes may mean. */
export const ARGUMENTS_BESIDE: Readonly<Record<'Resource' | 'Data' | 'Provider' | 'Module', readonly string[]>> = {
  Resource: ['count', 'for_each', 'depends_on', 'provider'],
  Data: ['count', 'for_each', 'depends_on', 'provider'],
  Provider: ['alias'],
  Module: ['source', ...CALL_ARGUMENTS],
};

/** The meta-arguments of `block`, and the attributes left for its provider or its module. `names` says where each is written. */
export function metaArgumentsOf(block: Header, attributes: Record<string, AttributeValue>, names: Record<string, Position>): [MetaArguments, Record<string, AttributeValue>] {
  const { count, for_each: forEach, depends_on: dependsOn, ...rest } = attributes;
  if (count && forEach) throw new ConfigError(`${spellHeader(block)} has count or for_each, not both`, names.for_each);

  return [{ ...(count && { count }), ...(forEach && { forEach }), ...(dependsOn && { dependsOn: dependsOnOf(dependsOn) }) }, rest];
}
