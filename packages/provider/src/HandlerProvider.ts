import type { CreateRequest, DataSourceHandler, Identity, PlannedChange, PlanRequest, Provider, ResourceHandler, UpdateRequest } from './Provider';
import type { Schema } from './Schema';

/** A provider made of one handler for each resource type and each data source type, which it hands every call to. */
export abstract class HandlerProvider implements Provider {
  abstract readonly name: string;
  readonly resources: string[];
  readonly dataSources: string[];
  readonly importable: string[];

  constructor(
    private readonly handlers: ReadonlyMap<string, ResourceHandler>,
    private readonly dataHandlers: ReadonlyMap<string, DataSourceHandler>
  ) {
    this.resources = [...handlers.keys()];
    this.dataSources = [...dataHandlers.keys()];
    this.importable = [...handlers].flatMap(([type, handler]) => (handler.importResource ? [type] : []));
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

  async identify(type: string, values: Record<string, unknown>): Promise<Identity | undefined> {
    return await this.handler(type).identify?.(values);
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
