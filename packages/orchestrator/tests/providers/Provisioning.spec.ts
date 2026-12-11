import { NamesNoValue, Provisioner } from '@clay/provider';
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

/** Prints, then fails, both quoting its token. */
const quoting: Provisioner = {
  type: 'shell',
  getSchema: async () => ({}),
  validate: async () => {},
  run: async (config, output) => {
    output(`token ${String(config.token)}`);
    throw new Error(`token ${String(config.token)} refused`);
  },
};

describe('Provisioning', () => {
  it('says what a provisioner that fails with no message throws', async () => {
    const registry: Pick<ProvisionerRegistry, 'get'> = { get: () => silent };
    const provisioning = new Provisioning(registry as ProvisionerRegistry, new Limit(1));

    await expect(provisioning.run('shell', { config: {}, sensitive: [] }, () => {})).rejects.toThrow(/^shell failed: RangeError$/);
  });

  it('shows what it prints and why it failed where the attribute marked sensitive is not set', async () => {
    const printed: string[] = [];
    const provisioning = new Provisioning({ get: () => quoting } as Pick<ProvisionerRegistry, 'get'> as ProvisionerRegistry, new Limit(1));

    await expect(provisioning.run('shell', { config: { token: null }, sensitive: [['token']] }, (line) => printed.push(line))).rejects.toThrow(
      /^shell failed: token null refused$/
    );
    expect(printed).toEqual(['token null']);
  });

  it('hides what it prints and why it failed where a sensitive value is set', async () => {
    const printed: string[] = [];
    const provisioning = new Provisioning({ get: () => quoting } as Pick<ProvisionerRegistry, 'get'> as ProvisionerRegistry, new Limit(1));

    await expect(provisioning.run('shell', { config: { token: 's3cret' }, sensitive: [['token']] }, (line) => printed.push(line))).rejects.toThrow(
      /^shell failed to run; a value given to it is sensitive, so the reason is not shown$/
    );
    expect(printed).toEqual(['a value given to it is sensitive, so what it prints is not shown']);
  });

  it('names itself before a reason it says names no value, where a sensitive value is set', async () => {
    const plain = {
      ...quoting,
      run: async () => {
        throw new NamesNoValue('"token" is refused');
      },
    };
    const provisioning = new Provisioning({ get: () => plain } as Pick<ProvisionerRegistry, 'get'> as ProvisionerRegistry, new Limit(1));

    await expect(provisioning.run('shell', { config: { token: 's3cret' }, sensitive: [['token']] }, () => {})).rejects.toThrow(/^shell failed: "token" is refused$/);
  });
});
