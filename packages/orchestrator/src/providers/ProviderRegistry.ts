import { askOutside, askOutsideNow, ExpectedError, isName, NAME_RULE } from '@clay/core';
import { DataBlock, ResourceBlock } from '@clay/parser';
import { Provider, Schema } from '@clay/provider';
import { isDeepStrictEqual } from 'node:util';

import { notKnown } from '../fromPackage';
import { checkConfigSchema, checkDataSourceSchema, checkSchema } from './providerResult';

const METHODS = ['getSchema', 'validate', 'plan', 'read', 'getDataSourceSchema', 'validateDataSource', 'readDataSource', 'create', 'update', 'delete'] as const;
const OPTIONAL_METHODS = ['getConfigSchema', 'validateConfig', 'configure', 'identify', 'importResource'] as const;
const LISTS = ['resources', 'dataSources', 'importable'] as const;

const isTypes = (value: unknown) => Array.isArray(value) && value.every((type) => typeof type === 'string');

/** A provider from a package need not be what its type says. */
function checkShape(provider: Provider): void {
  if (typeof provider !== 'object' || provider === null) throw new ExpectedError('A provider is an object, which is a bug in the provider that gave none');

  // Reading a part may run the provider's code, so what that throws is told apart here from what the checks do.
  askOutsideNow(() => ['name' as const, ...LISTS, ...METHODS, ...OPTIONAL_METHODS].map((part) => provider[part]));

  if (typeof provider.name !== 'string') throw new ExpectedError('A provider has no name, which is a bug in the provider');
  for (const list of LISTS)
    if (!isTypes(provider[list] ?? (list === 'importable' ? [] : undefined)))
      throw new ExpectedError(`A provider has no list of type names in "${list}", which is a bug in the provider`);
  const missing = [...METHODS, ...OPTIONAL_METHODS.filter((method) => provider[method] !== undefined)].find((method) => typeof provider[method] !== 'function');
  if (missing !== undefined) throw new ExpectedError(`A provider has no method "${missing}", which is a bug in the provider`);
}

/** A name no configuration can write, an importable type the provider does not make, or one with no way to import it, is a fault in the provider. */
function checkProvider(provider: Provider): void {
  checkShape(provider);
  if (!isName(provider.name)) throw new ExpectedError(`A provider is named ${JSON.stringify(provider.name)}, which is a bug in the provider: a name ${NAME_RULE}`);

  for (const type of provider.importable ?? []) {
    if (!provider.resources.includes(type)) throw new ExpectedError(`A provider lists "${type}" as importable, but does not make it`);
    if (!provider.importResource) throw new ExpectedError(`A provider lists "${type}" as importable, but has no importResource`);
  }
}

const typesIn = (provider: Provider, list: (typeof LISTS)[number]) => [...(provider[list] ?? [])].sort();

/** Types are looked up in the instance registered, so each made for a run must be the same provider. */
function checkSame(made: Provider, registered: Provider): void {
  if (made.name !== registered.name) throw new ExpectedError(`The provider "${registered.name}" made for a run is named "${made.name}", which is a bug in the provider`);

  const differing = LISTS.find((list) => !isDeepStrictEqual(typesIn(made, list), typesIn(registered, list)));
  if (differing !== undefined)
    throw new ExpectedError(`The provider "${registered.name}" made for a run has other type names in "${differing}" than when it was registered, which is a bug in the provider`);
}

/**
 * One instance of each provider, never configured, answers what a provider is: its name, its types, its schemas, and whether a block is
 * valid. Each run makes its own instances to configure and work with.
 */
export class ProviderRegistry {
  private readonly providers: Map<string, Provider> = new Map();
  private readonly readers: Map<string, Provider> = new Map();
  private readonly named: Map<string, Provider> = new Map();
  private readonly factories: Map<string, () => Provider> = new Map();

  /** Everything is checked before anything is kept, so a provider refused leaves no type of it behind. */
  register(create: () => Provider, name?: string): void {
    const provider = create();
    checkProvider(provider);
    if (name !== undefined && provider.name !== name) throw new ExpectedError(`The provider is named "${provider.name}", not "${name}"`);
    if (this.named.has(provider.name)) throw new ExpectedError(`A provider named "${provider.name}" is already registered`);

    const taken = provider.resources.find((type) => this.providers.has(type));
    if (taken !== undefined) throw new ExpectedError(`Provider for resource type "${taken}" already registered`);
    const read = provider.dataSources.find((type) => this.readers.has(type));
    if (read !== undefined) throw new ExpectedError(`Provider for data source type "${read}" already registered`);

    for (const type of provider.resources) this.providers.set(type, provider);
    for (const type of provider.dataSources) this.readers.set(type, provider);
    this.named.set(provider.name, provider);
    this.factories.set(provider.name, create);
  }

  /** A new instance, not configured yet. */
  create(name: string): Provider {
    const create = this.factories.get(name);
    if (!create) throw new ExpectedError(`No provider is named "${name}"`);

    const provider = create();
    checkProvider(provider);
    checkSame(provider, this.byName(name));
    return provider;
  }

  resourcesOf(name: string): readonly string[] {
    return this.named.get(name)?.resources ?? [];
  }

  /** Looked up apart from resources, since a type may be one and not the other. */
  reader(type: string): Provider {
    const provider = this.readers.get(type);
    if (!provider) throw new ExpectedError(`No provider reads data source "${type}"${notKnown(type, this.readers.keys())}`);

    return provider;
  }

  handles(type: string): boolean {
    return this.providers.has(type);
  }

  has(name: string): boolean {
    return this.named.has(name);
  }

  /** Each provider's name, in the order registered. */
  names(): Iterable<string> {
    return this.named.keys();
  }

  /** The name of the provider that handles a resource or reads a data source. */
  handlerOf(block: ResourceBlock | DataBlock): string {
    return (block.type === 'Resource' ? this.get(block.resourceType) : this.reader(block.dataSourceType)).name;
  }

  get(type: string): Provider {
    const provider = this.providers.get(type);
    if (!provider) throw new ExpectedError(`No provider handles "${type}"${notKnown(type, this.providers.keys())}`);

    return provider;
  }

  /** Whether a block of the type may be imported, asked before any provider is called. */
  importable(type: string): boolean {
    return this.get(type).importable?.includes(type) === true;
  }

  async schema(type: string): Promise<Schema> {
    const provider = this.get(type);
    return checkSchema(type, await askOutside(() => provider.getSchema(type)));
  }

  /** What a `provider` block for it may set. */
  async configSchema(name: string): Promise<Schema> {
    const provider = this.byName(name);
    return checkConfigSchema(name, provider.getConfigSchema ? await askOutside(() => provider.getConfigSchema!()) : {});
  }

  async validateConfig(name: string, config: Record<string, unknown>): Promise<void> {
    const provider = this.byName(name);
    await askOutside(() => provider.validateConfig?.(config));
  }

  async validate(type: string, config: Record<string, unknown>): Promise<void> {
    const provider = this.get(type);
    await askOutside(() => provider.validate(type, config));
  }

  async validateDataSource(type: string, config: Record<string, unknown>): Promise<void> {
    const provider = this.reader(type);
    await askOutside(() => provider.validateDataSource(type, config));
  }

  private byName(name: string): Provider {
    const provider = this.named.get(name);
    if (!provider) throw new ExpectedError(`No provider is named "${name}"${notKnown(name, this.named.keys())}`);

    return provider;
  }

  async dataSourceSchema(type: string): Promise<Schema> {
    const provider = this.reader(type);
    return checkDataSourceSchema(type, await askOutside(() => provider.getDataSourceSchema(type)));
  }
}
