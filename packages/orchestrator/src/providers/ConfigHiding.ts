import type { CreateRequest, Identity, PlannedChange, PlanRequest, Provider, Schema, UpdateRequest } from '@clay/provider';

import { hidingReason, Sent } from './providerResult';

/**
 * A configured instance, whose calls on resources and data sources may quote what its block set: a sensitive value there hides the reason
 * of each, as it does at `configure`, but one the provider says quotes no sensitive setting of the block.
 */
export class ConfigHiding implements Provider {
  readonly name: string;
  readonly resources: string[];
  readonly dataSources: string[];
  readonly importable?: string[];
  readonly identify?: (type: string, values: Record<string, unknown>) => Promise<Identity | undefined>;
  readonly importResource?: (type: string, id: string, config: Record<string, unknown>) => Promise<Record<string, unknown> | null>;

  constructor(
    private readonly provider: Provider,
    private readonly config: Sent
  ) {
    this.name = provider.name;
    this.resources = provider.resources;
    this.dataSources = provider.dataSources;
    if (provider.importable) this.importable = provider.importable;
    if (provider.identify) this.identify = async (type, values) => await this.hiding(type, 'to identify', () => provider.identify!(type, values));
    if (provider.importResource) this.importResource = async (type, id, given) => await this.hiding(type, 'to import', () => provider.importResource!(type, id, given));
  }

  async getSchema(type: string): Promise<Schema> {
    return await this.provider.getSchema(type);
  }

  async validate(type: string, inputs: Record<string, unknown>): Promise<void> {
    await this.provider.validate(type, inputs);
  }

  async plan(type: string, request: PlanRequest): Promise<PlannedChange> {
    return await this.hiding(type, 'on its configuration', () => this.provider.plan(type, request));
  }

  async read(type: string, prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    return await this.hiding(type, 'to read', () => this.provider.read(type, prior));
  }

  async getDataSourceSchema(type: string): Promise<Schema> {
    return await this.provider.getDataSourceSchema(type);
  }

  async validateDataSource(type: string, inputs: Record<string, unknown>): Promise<void> {
    await this.provider.validateDataSource(type, inputs);
  }

  async readDataSource(type: string, inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    return await this.hiding(type, 'to read', () => this.provider.readDataSource(type, inputs));
  }

  async create(type: string, request: CreateRequest): Promise<Record<string, unknown>> {
    return await this.hiding(type, 'to create', () => this.provider.create(type, request));
  }

  async update(type: string, request: UpdateRequest): Promise<Record<string, unknown>> {
    return await this.hiding(type, 'to update', () => this.provider.update(type, request));
  }

  async delete(type: string, prior: Record<string, unknown>): Promise<void> {
    await this.hiding(type, 'to destroy', () => this.provider.delete(type, prior));
  }

  private async hiding<T>(type: string, doing: string, ask: () => Promise<T>): Promise<T> {
    return await hidingReason(type, [this.config], ask, doing, 'quotesConfig');
  }
}
