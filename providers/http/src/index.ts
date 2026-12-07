import type { CreateRequest, DataSourceHandler, PlannedChange, PlanRequest, Provider, ProviderKit, ProviderPackage, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';

import { HttpDataSource } from './HttpDataSource';

export class HttpProvider implements Provider {
  readonly name = 'http';
  readonly resources: string[];
  readonly dataSources: string[];
  private readonly handlers = new Map<string, ResourceHandler>();
  private readonly dataHandlers: Map<string, DataSourceHandler>;

  constructor(kit: ProviderKit) {
    this.dataHandlers = new Map<string, DataSourceHandler>([['http', new HttpDataSource(kit)]]);
    this.resources = [...this.handlers.keys()];
    this.dataSources = [...this.dataHandlers.keys()];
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

const httpProvider: ProviderPackage = (kit) => new HttpProvider(kit);

export default httpProvider;
