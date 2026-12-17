import { RETRY_NAMES } from '@clay/http';
import type { Retry, Tls } from '@clay/http';
import type { ProviderKit, Schema } from '@clay/provider';

import { Client, urlOf } from './Client';
import { Credentials, credentialsIn, unauthorized } from './credentials';
import { refusing } from './refusing';
import { OAuth, oauthIn, Tokens } from './oauth';
import { Api } from './RestObject';
import { retryIn } from './retrySettings';
import { checkTls, tlsIn, TlsSettings } from './tls';

const URL_SETTING = 'provider "http" "url"';

const named = (name: string) => `provider "http" "${name}"`;

const TLS_PLACE = { named, addresses: ['url', 'oauth_token_url'] };

/** Settings that stay here: what Clay trusts, the key it signs a handshake with, and how it tries. */
const NEVER_SENT = new Set(['ca_certificate_pem', 'client_key_pem', ...RETRY_NAMES]);

/** Paths are joined to it, so it takes no query or fragment. */
function baseOf(kit: ProviderKit, text: string): URL {
  const url = urlOf(kit, text, 'url', URL_SETTING);
  const refuse = refusing(kit, URL_SETTING, ['url']);
  if (url.search !== '') refuse(`is ${JSON.stringify(text)}; it takes an address with no "?", and a query in "query"`);
  if (url.hash !== '') refuse(`is ${JSON.stringify(text)}; it takes an address with no "#"`);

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
  private refusal = unauthorized({});

  constructor(
    private readonly kit: ProviderKit,
    private readonly client: Client
  ) {
    this.tokens = new Tokens(kit, client);
    this.retries = retryIn(kit, {}, named);
    this.settings = tlsIn(kit, {}, TLS_PLACE);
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
      ca_certificate_pem: { type: types.string },
      client_certificate_pem: { type: types.string },
      client_key_pem: { type: types.string, sensitive: true },
      ...Object.fromEntries(RETRY_NAMES.map((name) => [name, { type: types.number }])),
    };
  }

  sent(): string[] {
    return Object.keys(this.schema()).filter((name) => !NEVER_SENT.has(name));
  }

  check(config: Record<string, unknown>): void {
    if (typeof config.url === 'string') baseOf(this.kit, config.url);
    retryIn(this.kit, config, named);
    credentialsIn(this.kit, config);
    oauthIn(this.kit, config);
    checkTls(this.kit, config, TLS_PLACE);
  }

  configure(config: Record<string, unknown>): void {
    const { url } = config;
    this.retries = retryIn(this.kit, config, named);
    this.given = credentialsIn(this.kit, config);
    this.oauth = oauthIn(this.kit, config);
    this.settings = tlsIn(this.kit, config, TLS_PLACE);
    this.tokens = new Tokens(this.kit, this.client);
    this.refusal = unauthorized(config);
    this.address = undefined;
    if (this.kit.isUnknown(url)) this.address = 'unknown';
    else if (typeof url === 'string') this.address = baseOf(this.kit, url);
  }

  base(): URL {
    const { Refusal } = this.kit;
    if (this.address === undefined) throw new Refusal('rest_object needs the address of its API: set "url" in a provider "http" block');
    if (this.address === 'unknown') throw new Refusal('provider "http" "url" is not known until apply, so rest_object cannot reach its API yet');

    return this.address;
  }

  unauthorized(): string {
    return this.refusal;
  }

  retry(): Retry {
    return this.retries;
  }

  tls(): Tls {
    if (this.settings === 'later') throw new this.kit.Refusal('provider "http" sets certificates not known until apply, so rest_object cannot reach its API yet');

    return this.settings;
  }

  async credentials(): Promise<Exclude<Credentials, 'later'>> {
    const { given, oauth } = this;
    if (given === 'later' || oauth === 'later') throw new this.kit.Refusal('provider "http" sets credentials not known until apply, so rest_object cannot reach its API yet');
    if (oauth === undefined) return given;

    return { ...given, headers: { ...given.headers, authorization: await this.tokens.bearer(oauth, this.retries, this.tls()) } };
  }
}
