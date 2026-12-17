import { basicAuthorization } from '@clay/http';
import { isRecord } from '@clay/provider';
import type { ProviderKit } from '@clay/provider';

import { checkHeader, hasAuthorization } from './headers';
import { refusing } from './refusing';
import { stringsOf } from './stringsOf';

const PROVIDER = 'provider "http"';

const HEADERS = `${PROVIDER} "headers"`;

/** What every request to the API carries, or `later` where a value of it is not known until apply. */
export type Credentials = { readonly headers: Record<string, string>; readonly query: Record<string, string> } | 'later';

const mapOf = (value: unknown, isUnknown: (value: unknown) => boolean): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !isUnknown(value) ? (value as Record<string, unknown>) : {};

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

function basicOf(kit: ProviderKit, username: unknown, password: unknown, inHeaders: boolean): string | undefined {
  const basic = basicAuthorization(textOr(username), textOr(password), { username: '"username"', password: '"password"' }, refusing(kit, PROVIDER));
  if (basic !== undefined && inHeaders)
    throw new kit.Refusal(`${PROVIDER} sets "username" and an Authorization header in "headers"; give the credentials one way`, { quotes: ['headers'] });

  return basic;
}

const isSet = (value: unknown) => value !== null && value !== undefined;

/** What a 401 from the API comes of, by the names of the settings alone; a header or a query value of another name may be no credentials. */
export function unauthorized({ headers, username, oauth_token_url: tokenUrl }: Record<string, unknown>): string {
  if (isSet(username)) return `The server refuses "username" and "password" of ${PROVIDER}.`;
  if (isSet(tokenUrl)) return `The server refuses the token from "oauth_token_url" of ${PROVIDER}, which "oauth_scopes" and "oauth_params" may change.`;
  if (isRecord(headers) && hasAuthorization(headers)) return `The server refuses the Authorization header in "headers" of ${PROVIDER}.`;

  return `The server asks for credentials, which ${PROVIDER} gives in "username" and "password", "headers", "query" or the "oauth_" settings.`;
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
