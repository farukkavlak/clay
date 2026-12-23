import { Provisioner, types } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { Limit } from '../../src/providers/Limit';
import { ProviderInstances } from '../../src/providers/ProviderInstances';
import { ProviderRegistry } from '../../src/providers/ProviderRegistry';
import { Provisioning } from '../../src/providers/Provisioning';
import { ProvisionerRegistry } from '../../src/providers/ProvisionerRegistry';
import { SchemaTable } from '../../src/providers/Schemas';
import { anyProvider } from '../providers';

const BUG = new TypeError('x is undefined');

const provisioner: Provisioner = { type: 'print', getSchema: async () => ({ text: { type: types.string } }), validate: async () => {}, run: async () => {} };

const thrown = async () => {
  throw BUG;
};

describe('a bug in Clay while it asks code from outside', () => {
  it('is not taken for a provisioner that failed, which on_failure = continue would pass over', async () => {
    const registry = new ProvisionerRegistry();
    registry.register(provisioner);
    const print = () => {
      throw BUG;
    };

    await expect(new Provisioning(registry, new Limit(1)).run('print', { config: { text: 's3cret' }, sensitive: [['text']] }, print)).rejects.toBe(BUG);
  });

  it('is not taken for a refusal of a provider with no block', async () => {
    class Broken extends Limit {
      private asked = 0;

      override async run<T>(work: () => Promise<T>): Promise<T> {
        this.asked += 1;
        // The first is for the schema.
        if (this.asked > 1) throw BUG;
        return work();
      }
    }
    const registry = new ProviderRegistry();
    registry.register(() => anyProvider({ name: 'p' }));

    await expect(new ProviderInstances(registry, new SchemaTable('provider'), new Broken(1)).check('p')).rejects.toBe(BUG);
  });

  const providers = new ProviderRegistry();
  providers.register(() =>
    anyProvider({
      name: 'cloud',
      resources: ['disk'],
      dataSources: ['zone'],
      getSchema: thrown,
      getConfigSchema: thrown,
      getDataSourceSchema: thrown,
      validate: thrown,
      validateConfig: thrown,
      validateDataSource: thrown,
    })
  );
  const provisioners = new ProvisionerRegistry();
  provisioners.register({ type: 'print', getSchema: thrown, validate: thrown, run: thrown });

  it.each([
    ['schema', () => providers.schema('disk')],
    ['configSchema', () => providers.configSchema('cloud')],
    ['dataSourceSchema', () => providers.dataSourceSchema('zone')],
    ['validate', () => providers.validate('disk', {})],
    ['validateConfig', () => providers.validateConfig('cloud', {})],
    ['validateDataSource', () => providers.validateDataSource('zone', {})],
    ['schema of a provisioner', () => provisioners.schema('print')],
    ['validate of a provisioner', () => provisioners.validate('print', {})],
  ])('is told apart from what the code behind %s throws', async (_, ask) => {
    await expect(ask()).rejects.toMatchObject({ thrown: BUG });
  });
});
