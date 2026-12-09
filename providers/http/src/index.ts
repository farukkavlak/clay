import type {
  CreateRequest,
  DataSourceHandler,
  PlannedChange,
  PlanRequest,
  Provider,
  ProviderKit,
  ProviderPackage,
  ResourceHandler,
  RunPlace,
  Schema,
  UpdateRequest,
} from '@clay/provider';

import { RETRY_NAMES } from '@clay/http';
import type { Retry, Tls } from '@clay/http';

import { Client, urlOf } from './Client';
import { HttpDataSource } from './HttpDataSource';
import { RestObject } from './RestObject';
import { Credentials, credentialsIn } from './credentials';
import { OAuth, oauthIn, Tokens } from './oauth';
import { retryIn } from './retrySettings';
import { checkTls, tlsIn, TlsSettings } from './tls';

const importableIn = (handlers: Map<string, ResourceHandler>) => [...handlers].flatMap(([type, handler]) => (handler.importResource ? [type] : []));

const URL_SETTING = 'provider "http" "url"';

/** Paths are joined to it, so it takes no query or fragment. */
function baseOf(text: string): URL {
  const url = urlOf(text, URL_SETTING);
  if (url.search !== '') throw new Error(`${URL_SETTING} is ${JSON.stringify(text)}; it takes an address with no "?", and a query in "query"`);
  if (url.hash !== '') throw new Error(`${URL_SETTING} is ${JSON.stringify(text)}; it takes an address with no "#"`);

  return url;
}

export class HttpProvider implements Provider {
  readonly name = 'http';
  readonly resources: string[];
  readonly dataSources: string[];
  readonly importable: string[];
  private readonly handlers: Map<string, ResourceHandler>;
  private readonly dataHandlers: Map<string, DataSourceHandler>;
  /** Unknown while a plan cannot know it; the apply configures again with every value known. */
  private base: URL | 'unknown' | undefined;
  private retry: Retry;
  private credentials: Credentials = { headers: {}, query: {} };
  private oauth: OAuth | 'later' | undefined;
  private tokens: Tokens;
  private tls: TlsSettings;

  constructor(
    private readonly kit: ProviderKit,
    private readonly place: RunPlace,
    private readonly client = new Client()
  ) {
    this.tokens = new Tokens(client);
    this.retry = retryIn(kit, {});
    this.tls = tlsIn(kit, place, {});
    const api = { base: () => this.baseUrl(), retry: () => this.retry, tls: () => this.tlsSent(), credentials: () => this.credentialsSent() };
    this.handlers = new Map<string, ResourceHandler>([['rest_object', new RestObject(kit, client, api)]]);
    this.dataHandlers = new Map<string, DataSourceHandler>([['http', new HttpDataSource(kit, client)]]);
    this.resources = [...this.handlers.keys()];
    this.dataSources = [...this.dataHandlers.keys()];
    this.importable = importableIn(this.handlers);
  }

  async getConfigSchema(): Promise<Schema> {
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

  async validateConfig(config: Record<string, unknown>): Promise<void> {
    if (typeof config.url === 'string') baseOf(config.url);
    retryIn(this.kit, config);
    credentialsIn(this.kit, config);
    oauthIn(this.kit, config);
    checkTls(this.kit, config);
  }

  // Optional, since the data source needs no provider block.
  async configure(config: Record<string, unknown>): Promise<void> {
    const { url } = config;
    this.retry = retryIn(this.kit, config);
    this.credentials = credentialsIn(this.kit, config);
    this.oauth = oauthIn(this.kit, config);
    this.tls = tlsIn(this.kit, this.place, config);
    this.tokens = new Tokens(this.client);
    this.base = undefined;
    if (this.kit.isUnknown(url)) this.base = 'unknown';
    else if (typeof url === 'string') this.base = baseOf(url);
  }

  private baseUrl(): URL {
    if (this.base === undefined) throw new Error('rest_object needs the address of its API: set "url" in a provider "http" block');
    if (this.base === 'unknown') throw new Error('provider "http" "url" is not known until apply, so rest_object cannot reach its API yet');

    return this.base;
  }

  private tlsSent(): Tls {
    if (this.tls === 'later') throw new Error('provider "http" names certificate files not known until apply, so rest_object cannot reach its API yet');

    return this.tls;
  }

  private async credentialsSent(): Promise<Exclude<Credentials, 'later'>> {
    const { credentials, oauth } = this;
    if (credentials === 'later' || oauth === 'later') throw new Error('provider "http" sets credentials not known until apply, so rest_object cannot reach its API yet');
    if (oauth === undefined) return credentials;

    return { ...credentials, headers: { ...credentials.headers, authorization: await this.tokens.bearer(oauth, this.retry, this.tlsSent()) } };
  }

  private handler(type: string): ResourceHandler {
    const handler = this.handlers.get(type);
    if (!handler) throw new Error(`Unsupported resource type: ${type}`);

    return handler;
  }

  private dataHandler(type: string): DataSourceHandler {
    const handler = this.dataHandlers.get(type);
    if (!handler) throw new Error(`Unsupported data source type: ${type}`);

    return handler;
  }

  async getSchema(type: string): Promise<Schema> {
    return await this.handler(type).getSchema();
  }

  async validate(type: string, inputs: Record<string, unknown>): Promise<void> {
    await this.handler(type).validate(inputs);
  }

  async plan(type: string, request: PlanRequest): Promise<PlannedChange> {
    return await this.handler(type).plan(request);
  }

  async read(type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return await this.handler(type).read(prior);
  }

  async create(type: string, request: CreateRequest): Promise<Record<string, unknown>> {
    return await this.handler(type).create(request);
  }

  async update(type: string, request: UpdateRequest): Promise<Record<string, unknown>> {
    return await this.handler(type).update(request);
  }

  async delete(type: string, prior: Record<string, unknown>): Promise<void> {
    await this.handler(type).delete(prior);
  }

  async importResource(type: string, id: string, config: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const handler = this.handler(type);
    if (!handler.importResource) throw new Error(`${type} cannot be imported`);

    return await handler.importResource(id, config);
  }

  async getDataSourceSchema(type: string): Promise<Schema> {
    return await this.dataHandler(type).getSchema();
  }

  async validateDataSource(type: string, inputs: Record<string, unknown>): Promise<void> {
    await this.dataHandler(type).validate(inputs);
  }

  async readDataSource(type: string, inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    return await this.dataHandler(type).read(inputs);
  }
}

const httpProvider: ProviderPackage = (kit, place) => new HttpProvider(kit, place);

export default httpProvider;
