import { RETRY_NAMES } from '@clay/http';
import type { Retry, Tls } from '@clay/http';
import type { ProviderKit, RunPlace, Schema } from '@clay/provider';

import { Client, urlOf } from './Client';
import { Credentials, credentialsIn } from './credentials';
import { OAuth, oauthIn, Tokens } from './oauth';
import { Api } from './RestObject';
import { retryIn } from './retrySettings';
import { checkTls, tlsIn, TlsSettings } from './tls';

const URL_SETTING = 'provider "http" "url"';

/** Paths are joined to it, so it takes no query or fragment. */
function baseOf(text: string): URL {
  const url = urlOf(text, URL_SETTING);
  if (url.search !== '') throw new Error(`${URL_SETTING} is ${JSON.stringify(text)}; it takes an address with no "?", and a query in "query"`);
  if (url.hash !== '') throw new Error(`${URL_SETTING} is ${JSON.stringify(text)}; it takes an address with no "#"`);

  return url;
}

/** The API a provider "http" block names, and how each request to it is sent. */
export class HttpApi implements Api {
  /** Unknown while a plan cannot know it; the apply configures again with every value known. */
  private address: URL | 'unknown' | undefined;
  private retries: Retry;
  private given: Credentials = { headers: {}, query: {} };
  private oauth: OAuth | 'later' | undefined;
  private tokens: Tokens;
  private settings: TlsSettings;

  constructor(
    private readonly kit: ProviderKit,
    private readonly place: RunPlace,
    private readonly client: Client
  ) {
    this.tokens = new Tokens(client);
    this.retries = retryIn(kit, {});
    this.settings = tlsIn(kit, place, {});
  }

  schema(): Schema {
    const { types } = this.kit;
    return {
      url: { type: types.string },
      headers: { type: types.map(types.string) },
      query: { type: types.map(types.string) },
      username: { type: types.string },
      password: { type: types.string, sensitive: true },
      oauth_token_url: { type: types.string },
      oauth_client_id: { type: types.string },
      oauth_client_secret: { type: types.string, sensitive: true },
      oauth_scopes: { type: types.list(types.string) },
      oauth_params: { type: types.map(types.string) },
      ca_certificate: { type: types.string },
      client_certificate: { type: types.string },
      client_key: { type: types.string },
      ...Object.fromEntries(RETRY_NAMES.map((name) => [name, { type: types.number }])),
    };
  }

  check(config: Record<string, unknown>): void {
    if (typeof config.url === 'string') baseOf(config.url);
    retryIn(this.kit, config);
    credentialsIn(this.kit, config);
    oauthIn(this.kit, config);
    checkTls(this.kit, config);
  }

  configure(config: Record<string, unknown>): void {
    const { url } = config;
    this.retries = retryIn(this.kit, config);
    this.given = credentialsIn(this.kit, config);
    this.oauth = oauthIn(this.kit, config);
    this.settings = tlsIn(this.kit, this.place, config);
    this.tokens = new Tokens(this.client);
    this.address = undefined;
    if (this.kit.isUnknown(url)) this.address = 'unknown';
    else if (typeof url === 'string') this.address = baseOf(url);
  }

  base(): URL {
    const { NamesNoValue } = this.kit;
    if (this.address === undefined) throw new NamesNoValue('rest_object needs the address of its API: set "url" in a provider "http" block');
    if (this.address === 'unknown') throw new NamesNoValue('provider "http" "url" is not known until apply, so rest_object cannot reach its API yet');

    return this.address;
  }

  retry(): Retry {
    return this.retries;
  }

  tls(): Tls {
    if (this.settings === 'later') throw new this.kit.NamesNoValue('provider "http" names certificate files not known until apply, so rest_object cannot reach its API yet');

    return this.settings;
  }

  async credentials(): Promise<Exclude<Credentials, 'later'>> {
    const { given, oauth } = this;
    if (given === 'later' || oauth === 'later') throw new this.kit.NamesNoValue('provider "http" sets credentials not known until apply, so rest_object cannot reach its API yet');
    if (oauth === undefined) return given;

    return { ...given, headers: { ...given.headers, authorization: await this.tokens.bearer(oauth, this.retries, this.tls()) } };
  }
}
