import { basicAuthorization } from '@clay/http';
import type { ProviderKit } from '@clay/provider';

import { checkHeader } from './headers';
import { refusing } from './refusing';

const PROVIDER = 'provider "http"';

const HEADERS = `${PROVIDER} "headers"`;

/** What every request to the API carries, or `later` where a value of it is not known until apply. */
export type Credentials = { readonly headers: Record<string, string>; readonly query: Record<string, string> } | 'later';

const mapOf = (value: unknown, isUnknown: (value: unknown) => boolean): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !isUnknown(value) ? (value as Record<string, unknown>) : {};

/** A value set to null is left out. */
const stringsOf = (set: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(set).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

/** Each name once in any case; gives the names in lower case. */
function checkHeaders(kit: ProviderKit, set: Record<string, unknown>): Set<string> {
  const seen = new Map<string, string>();
  const quotes = { quotes: ['headers'] };
  for (const [name, value] of Object.entries(set)) {
    checkHeader(kit, name, value, 'headers', HEADERS);
    const lower = name.toLowerCase();
    // Node counts the body for it, and a second count could only disagree.
    if (lower === 'content-length') throw new kit.Refusal(`${HEADERS} sets ${name}, which Clay works out from the body it sends`, quotes);
    const other = seen.get(lower);
    if (other !== undefined) throw new kit.Refusal(`${HEADERS} sets ${other} and ${name}, which name the same header`, quotes);
    seen.set(lower, name);
  }

  return new Set(seen.keys());
}

function checkQuery({ Refusal }: ProviderKit, asked: Record<string, unknown>): Record<string, unknown> {
  if (Object.hasOwn(asked, '')) throw new Refusal(`${PROVIDER} "query" names a parameter ""; each takes a name`, { quotes: ['query'] });

  return asked;
}

const textOr = (value: unknown) => (typeof value === 'string' ? value : undefined);

function basicOf(kit: ProviderKit, username: unknown, password: unknown, hasAuthorization: boolean): string | undefined {
  const basic = basicAuthorization(textOr(username), textOr(password), { username: '"username"', password: '"password"' }, refusing(kit, PROVIDER));
  if (basic !== undefined && hasAuthorization)
    throw new kit.Refusal(`${PROVIDER} sets "username" and an Authorization header in "headers"; give the credentials one way`, { quotes: ['headers'] });

  return basic;
}

/** Each value known is checked; a request waits for the rest, since one sent without them would be answered as for no one. */
export function credentialsIn(kit: ProviderKit, { headers, username, password, query }: Record<string, unknown>): Credentials {
  const { isUnknown } = kit;
  const set = mapOf(headers, isUnknown);
  const names = checkHeaders(kit, set);
  const basic = isUnknown(username) || isUnknown(password) ? undefined : basicOf(kit, username, password, names.has('authorization'));
  const asked = checkQuery(kit, mapOf(query, isUnknown));
  if ([headers, username, password, query, ...Object.values(set), ...Object.values(asked)].some((value) => isUnknown(value))) return 'later';

  const sent = stringsOf(set);
  return { headers: basic === undefined ? sent : { ...sent, Authorization: basic }, query: stringsOf(asked) };
}
