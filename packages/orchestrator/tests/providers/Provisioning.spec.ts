import { Provisioner } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { Limit } from '../../src/providers/Limit';
import { Provisioning } from '../../src/providers/Provisioning';
import { ProvisionerRegistry } from '../../src/providers/ProvisionerRegistry';

const silent: Provisioner = {
  type: 'shell',
  getSchema: async () => ({}),
  validate: async () => {},
  run: async () => {
    throw Object.assign(new RangeError('x'), { message: '' });
  },
};

describe('Provisioning', () => {
  it('says what a provisioner that fails with no message throws', async () => {
    const registry: Pick<ProvisionerRegistry, 'get'> = { get: () => silent };
    const provisioning = new Provisioning(registry as ProvisionerRegistry, new Limit(1));

    await expect(provisioning.run('shell', { config: {}, sensitive: [] }, () => {})).rejects.toThrow(/^shell failed: RangeError$/);
  });
});
