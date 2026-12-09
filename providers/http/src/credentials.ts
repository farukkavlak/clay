import type { ProviderKit } from '@clay/provider';

import { checkHeader } from './headers';

const HEADERS = 'provider "http" "headers"';

/** What every request to the API carries, or `later` where a value of it is not known until apply. */
export type Credentials = { readonly headers: Record<string, string>; readonly query: Record<string, string> } | 'later';

const mapOf = (value: unknown, isUnknown: (value: unknown) => boolean): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !isUnknown(value) ? (value as Record<string, unknown>) : {};

/** A value set to null is left out. */
const stringsOf = (set: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(set).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

/** Each name once in any case; gives the names in lower case. */
function checkHeaders(set: Record<string, unknown>): Set<string> {
  const seen = new Map<string, string>();
  for (const [name, value] of Object.entries(set)) {
    checkHeader(name, value, HEADERS);
    const lower = name.toLowerCase();
    // Node counts the body for it, and a second count could only disagree.
    if (lower === 'content-length') throw new Error(`${HEADERS} sets ${name}, which Clay works out from the body it sends`);
    const other = seen.get(lower);
    if (other !== undefined) throw new Error(`${HEADERS} sets ${other} and ${name}, which name the same header`);
    seen.set(lower, name);
  }

  return new Set(seen.keys());
}

function checkQuery(asked: Record<string, unknown>): Record<string, unknown> {
  if (Object.hasOwn(asked, '')) throw new Error('provider "http" "query" names a parameter ""; each takes a name');

  return asked;
}

/** Basic auth cannot send a colon in a username, and sends a password only with one. */
function basicOf(username: unknown, password: unknown, hasAuthorization: boolean): string | undefined {
  if (typeof username !== 'string') {
    if (typeof password === 'string') throw new Error('provider "http" "password" is set and "username" is not; basic auth sends a password only with a username');

    return undefined;
  }
  if (username.includes(':')) throw new Error('provider "http" "username" holds a colon, which basic auth cannot send in a username');
  if (hasAuthorization) throw new Error(`provider "http" sets "username" and an Authorization header in "headers"; give the credentials one way`);

  return `Basic ${Buffer.from(`${username}:${typeof password === 'string' ? password : ''}`, 'utf8').toString('base64')}`;
}

/** Each value known is checked; a request waits for the rest, since one sent without them would be answered as for no one. */
export function credentialsIn({ isUnknown }: ProviderKit, { headers, username, password, query }: Record<string, unknown>): Credentials {
  const set = mapOf(headers, isUnknown);
  const names = checkHeaders(set);
  const basic = isUnknown(username) || isUnknown(password) ? undefined : basicOf(username, password, names.has('authorization'));
  const asked = checkQuery(mapOf(query, isUnknown));
  if ([headers, username, password, query, ...Object.values(set), ...Object.values(asked)].some((value) => isUnknown(value))) return 'later';

  const sent = stringsOf(set);
  return { headers: basic === undefined ? sent : { ...sent, Authorization: basic }, query: stringsOf(asked) };
}
