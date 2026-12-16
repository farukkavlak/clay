import { AttributeValue, MetaArguments } from '../ast';
import { Header, spellHeader } from '../body';
import { ConfigError } from '../ConfigError';
import { Position } from '../Position';
import { dependsOnOf } from './dependsOn';

/** The meta-arguments of `block`, and the attributes left for its provider or its module. `names` says where each is written. */
export function metaArgumentsOf(block: Header, attributes: Record<string, AttributeValue>, names: Record<string, Position>): [MetaArguments, Record<string, AttributeValue>] {
  const { count, for_each: forEach, depends_on: dependsOn, ...rest } = attributes;
  if (count && forEach) throw new ConfigError(`${spellHeader(block)} has count or for_each, not both`, names.for_each);

  return [{ ...(count && { count }), ...(forEach && { forEach }), ...(dependsOn && { dependsOn: dependsOnOf(dependsOn) }) }, rest];
}
