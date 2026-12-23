import { AttributePath, Schema } from '@clay/provider';
import { askOutside, ExpectedError, isExpected, ModuleAddress, reasonOf, Resource } from '@clay/core';
import { PlanAction } from '@clay/planner';
import { AttributeValue, ProviderBlock, spell, spellProvider } from '@clay/parser';

import { providerKey } from '../keys';
import { tryAt, withPlace } from '../place';
import { conformed, nameProblem, namesOf, writtenAt } from '../values/conformValues';
import { marksOf } from '../values/schemaMarks';
import { plainOf, Value } from '../values/Value';
import { ConfigHiding, ConfiguredProvider } from './ConfigHiding';
import { hidingReason } from './providerResult';
import { Limit } from './Limit';
import { ProviderRegistry } from './ProviderRegistry';
import { SchemaTable } from './Schemas';

/** A provider block, and how a value it writes is read in the root module. */
export interface Written {
  block: ProviderBlock;
  read: (value: AttributeValue) => Value;
}

/**
 * A plan action or an object in state keeps the alias of its instance, which anything else must say. A block, which has a position, is
 * refused: the instance it takes depends on its module, and its graph node holds it.
 */
export type Handled = (Resource | PlanAction | { resourceType: string; alias: string | undefined }) & { position?: never };

/** A provider no block configures said no, so there is no place to show it at. */
export class ProviderRefusal extends ExpectedError {}

/** What `configure` is given, and the paths of it that are sensitive. */
interface Configuration {
  config: Record<string, unknown>;
  sensitive: AttributePath[];
}

/**
 * One run's providers: each made new and configured by its node in the graph, before any block of its types asks it anything. A check of
 * values goes to the instance no run configures, so a block is valid or not whatever the configuration of its provider.
 */
export class ProviderInstances {
  private readonly configured = new Map<string, ConfiguredProvider>();

  constructor(
    private readonly registry: ProviderRegistry,
    // Loaded with the configuration, for each provider block.
    private readonly configSchemas: SchemaTable,
    private readonly limit: Limit
  ) {}

  async configure(name: string, written?: Written): Promise<void> {
    const { config, sensitive } = await this.check(name, written);
    const provider = this.registry.create(name);
    await this.ask(name, written, { config, sensitive }, () => askOutside(() => provider.configure?.(config)), 'to configure');

    this.configured.set(providerKey(name, written?.block.alias?.value), new ConfigHiding(provider, { sensitive, values: [config] }));
  }

  /** What the block sets, held to the provider's schema for it and to its own check; a check configures nothing, since a value may not be known yet. */
  async check(name: string, written?: Written): Promise<Configuration> {
    const configuration = written === undefined ? await this.unwritten(name) : this.conform(name, written);
    await this.ask(name, written, configuration, () => this.registry.validateConfig(name, configuration.config));

    return configuration;
  }

  private conform(name: string, { block, read }: Written): Configuration {
    const declaration = spell(block);
    const schema = this.configSchemas.get(name);
    const values = Object.fromEntries(
      Object.entries(block.attributes).map(([key, value]) => [key, tryAt(value.position, declaration, ModuleAddress.root, () => read(value))] as const)
    );
    try {
      const given = conformed(declaration, schema, values);
      return { config: plainOf(given), sensitive: marksOf(schema, given) };
    } catch (error) {
      throw withPlace(error, writtenAt(error, block), declaration, ModuleAddress.root);
    }
  }

  /** A refusal is placed at the block; with no block, it names the provider. */
  private async ask(name: string, written: Written | undefined, { config, sensitive }: Configuration, asked: () => Promise<void>, doing?: string): Promise<void> {
    const type = spellProvider(name, written?.block.alias?.value);
    try {
      await hidingReason(type, [{ sensitive, values: [config] }], () => this.limit.run(asked), doing);
    } catch (error) {
      if (written) throw withPlace(error, written.block.position, spell(written.block), ModuleAddress.root);
      if (!isExpected(error)) throw error;

      throw new ProviderRefusal(`${type}: ${reasonOf(error)}`, { cause: error });
    }
  }

  /** With no provider block, nothing is set, which a provider that requires a value refuses. */
  private async unwritten(name: string): Promise<Configuration> {
    const problem = nameProblem(`provider "${name}"`, namesOf(await this.limit.run(() => this.registry.configSchema(name))), []);
    if (problem) throw new ExpectedError(`${problem.message}, but the configuration has no provider "${name}" block`);

    return { config: {}, sensitive: [] };
  }

  get(of: Handled): ConfiguredProvider {
    return this.instance(this.registry.get(of.resourceType).name, of.alias);
  }

  /** Looked up apart from resources, since a type may be one and not the other. */
  reader(type: string, alias: string | undefined): ConfiguredProvider {
    return this.instance(this.registry.reader(type).name, alias);
  }

  async validate(type: string, config: Record<string, unknown>): Promise<void> {
    await this.registry.validate(type, config);
  }

  async validateDataSource(type: string, config: Record<string, unknown>): Promise<void> {
    await this.registry.validateDataSource(type, config);
  }

  async schema(type: string): Promise<Schema> {
    return this.registry.schema(type);
  }

  private instance(name: string, alias: string | undefined): ConfiguredProvider {
    const provider = this.configured.get(providerKey(name, alias));
    if (!provider) throw new Error(`${spellProvider(name, alias)} is asked before it is configured, which is a bug in Clay`);

    return provider;
  }
}
