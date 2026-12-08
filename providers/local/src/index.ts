import type {
  CreateRequest,
  DataSourceHandler,
  Identity,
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

import { LocalFileDataSource } from './dataSources/LocalFileDataSource';
import { CommandExecResource } from './resources/CommandExecResource';
import { LocalFileResource } from './resources/LocalFileResource';
import { NullResource } from './resources/NullResource';
import { RandomStringResource } from './resources/RandomStringResource';

const importableIn = (handlers: Map<string, ResourceHandler>) => [...handlers].flatMap(([type, handler]) => (handler.importResource ? [type] : []));

export class LocalProvider implements Provider {
  readonly name = 'local';
  readonly resources: string[];
  readonly dataSources: string[];
  readonly importable: string[];
  private readonly handlers: Map<string, ResourceHandler>;
  private readonly dataHandlers: Map<string, DataSourceHandler>;

  constructor(kit: ProviderKit, { root }: RunPlace) {
    this.handlers = new Map<string, ResourceHandler>([
      ['local_file', new LocalFileResource(kit, root)],
      ['random_string', new RandomStringResource(kit)],
      ['null_resource', new NullResource(kit)],
      ['command_exec', new CommandExecResource(kit, root)],
    ]);
    this.dataHandlers = new Map<string, DataSourceHandler>([['local_file', new LocalFileDataSource(kit, root)]]);
    this.resources = [...this.handlers.keys()];
    this.dataSources = [...this.dataHandlers.keys()];
    this.importable = importableIn(this.handlers);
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

export const localProvider: ProviderPackage = (kit, place) => new LocalProvider(kit, place);

export { LocalFileResource } from './resources/LocalFileResource';
export { RandomStringResource } from './resources/RandomStringResource';
export { NullResource } from './resources/NullResource';
export { CommandExecResource } from './resources/CommandExecResource';
export { LocalExecProvisioner } from './provisioners/LocalExecProvisioner';
