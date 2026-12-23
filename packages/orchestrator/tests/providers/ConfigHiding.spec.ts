import { Provider, Refusal } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { ConfigHiding, ConfiguredProvider } from '../../src/providers/ConfigHiding';
import { hidingReason, Sent } from '../../src/providers/providerResult';
import { anyProvider } from '../providers';

const BLOCK: Sent = { sensitive: [['url']], values: [{ url: 'https://tenant.example' }] };

const failing = async () => {
  throw new Error('POST https://tenant.example/things got no answer');
};

/** An instance whose create throws `error`. */
const throwing = (error: Error) =>
  new ConfigHiding(
    anyProvider({
      create: async () => {
        throw error;
      },
    }),
    BLOCK
  );

const PLAN = { config: {}, prior: null, proposed: {} };
const CREATE = { config: {}, planned: {}, made: () => {} };
const UPDATE = { config: {}, prior: {}, planned: {} };

const calls: [string, Partial<Provider>, (provider: ConfiguredProvider) => Promise<unknown>, string][] = [
  ['plan', { plan: failing }, (provider) => provider.plan('t', PLAN), 'on its configuration'],
  ['read', { read: failing }, (provider) => provider.read('t', {}), 'to read'],
  ['readDataSource', { readDataSource: failing }, (provider) => provider.readDataSource('t', {}), 'to read'],
  ['create', { create: failing }, (provider) => provider.create('t', CREATE), 'to create'],
  ['update', { update: failing }, (provider) => provider.update('t', UPDATE), 'to update'],
  ['delete', { delete: failing }, (provider) => provider.delete('t', {}), 'to destroy'],
  ['identify', { identify: failing }, (provider) => provider.identify!('t', {}), 'to identify'],
  ['importResource', { importResource: failing }, (provider) => provider.importResource!('t', 'id', {}), 'to import'],
];

describe('a configured instance whose block sets a sensitive value', () => {
  it.each(calls)('hides the reason %s gives', async (_name, parts, call, doing) => {
    await expect(call(new ConfigHiding(anyProvider(parts), BLOCK))).rejects.toThrow(`t failed ${doing}; a value given to it is sensitive, so the reason is not shown`);
  });

  it('shows a reason that quotes no sensitive setting of the block, with what it quotes of the call', async () => {
    const refusal = new Refusal('"path" is "/a"', { quotes: ['path'] });
    const provider = new ConfigHiding(
      anyProvider({
        create: async () => {
          throw refusal;
        },
      }),
      BLOCK
    );

    await expect(provider.create('t', CREATE)).rejects.toHaveProperty('thrown', new Refusal('"path" is "/a"', { quotes: ['path'] }));
  });

  it('hides a reason that says it quotes a sensitive setting of the block', async () => {
    const provider = throwing(new Refusal('POST /things answered 404', { quotesConfig: ['url'] }));

    await expect(provider.create('t', CREATE)).rejects.toThrow('t failed to create; a value given to it is sensitive, so the reason is not shown');
  });

  it('shows a reason that quotes a setting of the call named as one of the block', async () => {
    const provider = throwing(new Refusal('"url" is "/x"', { quotes: ['url'] }));

    await expect(provider.create('t', CREATE)).rejects.toHaveProperty('thrown', new Refusal('"url" is "/x"', { quotes: ['url'] }));
  });

  it('leaves the reason it shows to be hidden where it says it quotes a sensitive setting of the call', async () => {
    const provider = throwing(new Refusal('"path" is not plain', { quotes: ['path'] }));
    const call: Sent = { sensitive: [['path']], values: [{ path: '/s3cret' }] };

    await expect(hidingReason('t', [call], () => provider.create('t', CREATE), 'to create')).rejects.toThrow(
      't failed to create; a value given to it is sensitive, so the reason is not shown'
    );
  });

  const CALL: Sent = { sensitive: [['data']], values: [{ data: 's3cret' }] };

  it('leaves the shorter reason to be shown where the whole quotes a sensitive setting of the call', async () => {
    const provider = throwing(new Refusal('POST answered 422: taken', { quotes: ['data'], shorter: new Refusal('POST answered 422') }));

    await expect(hidingReason('t', [CALL], () => provider.create('t', CREATE), 'to create')).rejects.toHaveProperty('thrown', new Refusal('POST answered 422'));
  });

  it('drops a shorter reason that quotes a sensitive setting of the block, so the call cannot show it', async () => {
    const provider = throwing(new Refusal('answered 422: taken', { quotes: ['data'], shorter: new Refusal('POST /things answered 422', { quotesConfig: ['url'] }) }));

    await expect(hidingReason('t', [CALL], () => provider.create('t', CREATE), 'to create')).rejects.toThrow(
      't failed to create; a value given to it is sensitive, so the reason is not shown'
    );
  });

  it('shows every reason where the block sets no sensitive value', async () => {
    const provider = new ConfigHiding(anyProvider({ create: failing }), { sensitive: [], values: [{ url: 'https://tenant.example' }] });

    await expect(provider.create('t', CREATE)).rejects.toThrow('POST https://tenant.example/things got no answer');
  });

  it('has identify and importResource only where the provider has them', () => {
    const provider = new ConfigHiding(anyProvider(), BLOCK);

    expect([provider.identify, provider.importResource]).toEqual([undefined, undefined]);
  });

  it('answers as the provider does', async () => {
    const provider = new ConfigHiding(anyProvider({ name: 'p', resources: ['t'], importable: ['t'], read: async () => ({ id: 'a' }) }), BLOCK);

    expect([provider.name, provider.resources, provider.importable, await provider.read('t', {})]).toEqual(['p', ['t'], ['t'], { id: 'a' }]);
  });
});
