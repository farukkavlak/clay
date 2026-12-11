import { HandlerProvider } from '@clay/provider';
import type { DataSourceHandler, ProviderKit, ProviderPackage, ResourceHandler, Schema } from '@clay/provider';

import { Client } from './Client';
import { HttpApi } from './HttpApi';
import { HttpDataSource } from './HttpDataSource';
import { RestObject } from './RestObject';

class HttpProvider extends HandlerProvider {
  readonly name = 'http';
  private readonly api: HttpApi;

  constructor(kit: ProviderKit, client = new Client()) {
    const api = new HttpApi(kit, client);
    super(new Map<string, ResourceHandler>([['rest_object', new RestObject(kit, client, api)]]), new Map<string, DataSourceHandler>([['http', new HttpDataSource(kit, client)]]));
    this.api = api;
  }

  async getConfigSchema(): Promise<Schema> {
    return this.api.schema();
  }

  async validateConfig(config: Record<string, unknown>): Promise<void> {
    this.api.check(config);
  }

  // Optional, since the data source needs no provider block.
  async configure(config: Record<string, unknown>): Promise<void> {
    this.api.configure(config);
  }
}

const httpProvider: ProviderPackage = (kit) => new HttpProvider(kit);

export default httpProvider;
