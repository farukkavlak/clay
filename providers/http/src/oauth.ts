import type { Retry, Tls } from '@clay/http';
import { isRecord } from '@clay/provider';
import type { ProviderKit, Refusal } from '@clay/provider';

import { Answer, Client, isSuccess, isUnanswered, jsonTextIn, textIn, triedOf, urlOf } from './Client';

/** What the client credentials grant of OAuth2 asks for a token with. */
export interface OAuth {
  readonly tokenUrl: URL;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scopes: readonly string[];
  readonly params: Readonly<Record<string, string>>;
}

const NAMES = ['oauth_token_url', 'oauth_client_id', 'oauth_client_secret', 'oauth_scopes', 'oauth_params'];
const REQUIRED = ['oauth_token_url', 'oauth_client_id', 'oauth_client_secret'];

/** Set by Clay in each token request. */
const OWN_PARAMS = new Set(['grant_type', 'scope', 'client_id', 'client_secret']);

const named = (name: string) => `provider "http" "${name}"`;

/** `taken` is one of Clay's own names, so the reason quotes nothing given. */
function checkParams({ Refusal }: ProviderKit, params: Record<string, unknown>): void {
  const taken = Object.keys(params).find((name) => OWN_PARAMS.has(name));
  if (taken !== undefined) throw new Refusal(`${named('oauth_params')} sets "${taken}", which Clay sends itself`);
}

/** One way of signing in: a username, or an Authorization header, would be sent beside the token. */
function checkAlone({ Refusal }: ProviderKit, { username, headers }: Record<string, unknown>): void {
  if (typeof username === 'string') throw new Refusal('provider "http" sets "username" and OAuth2; give the credentials one way');
  if (isRecord(headers) && Object.keys(headers).some((name) => name.toLowerCase() === 'authorization'))
    throw new Refusal('provider "http" sets an Authorization header in "headers" and OAuth2; give the credentials one way', { quotes: ['headers'] });
}

/** A scope is sent in one string, each apart from the next by a space. */
function checkScopes({ Refusal }: ProviderKit, scopes: unknown[]): void {
  const odd = scopes.find((scope) => typeof scope === 'string' && (scope === '' || /\s/.test(scope)));
  if (odd !== undefined) throw new Refusal(`${named('oauth_scopes')} holds ${JSON.stringify(odd)}; a scope is a word with no space`, { quotes: ['oauth_scopes'] });
}

const stringsIn = (values: unknown): string[] => (Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : []);

/** Undefined where the block sets none of it; `later` where a value is not known until apply. Each value known is checked first. */
export function oauthIn(kit: ProviderKit, config: Record<string, unknown>): OAuth | 'later' | undefined {
  const { isUnknown } = kit;
  const set = NAMES.filter((name) => config[name] !== null && config[name] !== undefined);
  if (set.length === 0) return undefined;

  const missing = REQUIRED.filter((name) => !set.includes(name));
  if (missing.length > 0)
    throw new kit.Refusal(`provider "http" sets ${set.map((name) => `"${name}"`).join(', ')}; OAuth2 also needs ${missing.map((name) => `"${name}"`).join(', ')}`);
  checkAlone(kit, config);
  const { oauth_token_url: url, oauth_client_id: clientId, oauth_client_secret: clientSecret, oauth_scopes: scopes, oauth_params: params } = config;
  if (typeof url === 'string') urlOf(kit, url, 'oauth_token_url', named('oauth_token_url'));
  if (Array.isArray(scopes)) checkScopes(kit, scopes);
  const given = isRecord(params) && !isUnknown(params) ? params : {};
  checkParams(kit, given);

  const values = [url, clientId, clientSecret, scopes, params, ...(Array.isArray(scopes) ? scopes : []), ...Object.values(given)];
  if (values.some((value) => isUnknown(value))) return 'later';

  const tokenUrl = urlOf(kit, url as string, 'oauth_token_url', named('oauth_token_url'));
  const sent = Object.fromEntries(Object.entries(given).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  return { tokenUrl, clientId: clientId as string, clientSecret: clientSecret as string, scopes: stringsIn(scopes), params: sent };
}

/** How long before it ends a token is asked for again, so one does not end on its way. */
const LEEWAY_MS = 30_000;

/** As a form encodes it, a space as `+`. */
const formEncoded = (text: string) => new URLSearchParams([['', text]]).toString().slice(1);

/** RFC 6749 form-encodes the id and the secret before they go in the header. */
const basicOf = ({ clientId, clientSecret }: OAuth) => `Basic ${Buffer.from(`${formEncoded(clientId)}:${formEncoded(clientSecret)}`, 'utf8').toString('base64')}`;

/** The codes RFC 6749 gives a token request. */
const ERROR_CODES = new Set(['invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope']);

/** A code of the standard alone: anything else is the server's own words, and some quote the secret back. */
function errorCodeIn(body: string): string | undefined {
  let said: unknown;
  try {
    said = JSON.parse(body);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }

  return isRecord(said) && typeof said.error === 'string' && ERROR_CODES.has(said.error) ? said.error : undefined;
}

/** Seconds, as a number or as text, which some servers send; anything else is no end. */
function secondsIn(value: unknown): number {
  const seconds = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

  return typeof seconds === 'number' && seconds > 0 ? seconds : Infinity;
}

/** A query of the token URL may hold a key, so a message names the address without it. */
const shown = ({ origin, pathname }: URL) => `${origin}${pathname}`;

function formOf({ params, scopes, clientId, clientSecret }: OAuth, inBody: boolean): string {
  const form = new URLSearchParams({ ...params, grant_type: 'client_credentials' });
  if (scopes.length > 0) form.set('scope', scopes.join(' '));
  if (inBody) {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  }

  return form.toString();
}

interface Held {
  readonly token: string;
  readonly until: number;
}

/** A token, asked for once and again only as it ends; requests that need one at the same time wait for the same ask. */
export class Tokens {
  private held: Held | undefined;
  private asking: Promise<Held> | undefined;
  /** A server that refuses the id and secret in a header may take them in the body, as some do. */
  private inBody = false;

  constructor(
    private readonly kit: ProviderKit,
    private readonly client: Client,
    private readonly now: () => number = Date.now
  ) {}

  async bearer(oauth: OAuth, retry: Retry, tls: Tls): Promise<string> {
    if (this.held === undefined || this.now() >= this.held.until - LEEWAY_MS) {
      this.asking ??= this.ask(oauth, retry, tls).finally(() => {
        this.asking = undefined;
      });
      this.held = await this.asking;
    }

    return `Bearer ${this.held.token}`;
  }

  private async ask(oauth: OAuth, retry: Retry, tls: Tls): Promise<Held> {
    let answer = await this.post(oauth, retry, tls);
    if (!this.inBody && (answer.status === 400 || answer.status === 401)) {
      this.inBody = true;
      answer = await this.post(oauth, retry, tls);
    }
    if (!isSuccess(answer.status)) throw this.refused(oauth, answer);

    return this.heldIn(oauth, answer.body);
  }

  private async post(oauth: OAuth, retry: Retry, tls: Tls) {
    const headers = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...(this.inBody ? {} : { authorization: basicOf(oauth) }) };

    try {
      return await this.client.send(oauth.tokenUrl, { method: 'POST', headers, body: formOf(oauth, this.inBody) }, { retry, repeatable: true, tls });
    } catch (error) {
      if (isUnanswered(error))
        throw this.refusal(
          error.message.replace(oauth.tokenUrl.href, () => shown(oauth.tokenUrl)),
          error
        );
      throw error;
    }
  }

  private refusal(message: string, cause?: Error): Refusal {
    return new this.kit.Refusal(message, { quotesConfig: ['oauth_token_url'], cause });
  }

  private failed({ tokenUrl }: OAuth, what: string, cause?: Error): Refusal {
    return this.refusal(`POST ${shown(tokenUrl)} ${what}`, cause);
  }

  private refused(oauth: OAuth, { status, tries, body }: Answer): Refusal {
    const code = errorCodeIn(textIn(body));
    const note = status === 401 || code === 'invalid_client' ? '\nThe token server refuses "oauth_client_id" and "oauth_client_secret" of provider "http".' : '';

    return this.failed(oauth, `answered ${status}${triedOf(tries)}${code === undefined ? '' : `: ${code}`}${note}`);
  }

  private heldIn(oauth: OAuth, bytes: Buffer): Held {
    const odd = (what: string, cause?: Error) => this.failed(oauth, `answered ${what}`, cause);
    const body = jsonTextIn(bytes, odd);
    let read: unknown;
    try {
      read = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) throw odd('no JSON', error);
      throw error;
    }
    if (!isRecord(read) || typeof read.access_token !== 'string' || read.access_token === '') throw odd('no "access_token"');
    if (typeof read.token_type === 'string' && read.token_type.toLowerCase() !== 'bearer') throw odd('a token of another type than bearer, the one Clay sends');

    return { token: read.access_token, until: this.now() + secondsIn(read.expires_in) * 1000 };
  }
}
