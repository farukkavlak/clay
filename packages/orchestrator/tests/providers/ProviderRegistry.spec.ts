import { Provider } from '@clay/provider';
import { describe, expect, it } from 'vitest';

import { ProviderRegistry } from '../../src/providers/ProviderRegistry';
import { anyProvider } from '../providers';

const register = (given: unknown, name?: string) => new ProviderRegistry().register(() => given as Provider, name);

describe('ProviderRegistry', () => {
  it.each([
    ['nothing', undefined, 'A provider is an object, which is a bug in the provider that gave none'],
    ['null', null, 'A provider is an object, which is a bug in the provider that gave none'],
    ['a promise', Promise.resolve(anyProvider()), 'A provider has no name, which is a bug in the provider'],
    ['no list of resources', { ...anyProvider(), resources: undefined }, 'A provider has no list of type names in "resources", which is a bug in the provider'],
    ['a data source that is no name', { ...anyProvider(), dataSources: [1] }, 'A provider has no list of type names in "dataSources", which is a bug in the provider'],
    ['an importable that is no list', { ...anyProvider(), importable: 5 }, 'A provider has no list of type names in "importable", which is a bug in the provider'],
    ['a validateConfig that is no method', { ...anyProvider(), validateConfig: 5 }, 'A provider has no method "validateConfig", which is a bug in the provider'],
    ['a configure that is no method', { ...anyProvider(), configure: 5 }, 'A provider has no method "configure", which is a bug in the provider'],
    ['no delete', { ...anyProvider(), delete: undefined }, 'A provider has no method "delete", which is a bug in the provider'],
  ])('refuses a provider that is or has %s', (_title, given, message) => {
    expect(() => register(given)).toThrow(new Error(message));
  });

  it('tells a part of a provider whose reading throws from a bug of its own', () => {
    const bug = new TypeError('x is undefined');
    const given = Object.defineProperty(anyProvider(), 'resources', {
      get() {
        throw bug;
      },
    });

    expect(() => register(given)).toThrow(expect.objectContaining({ thrown: bug }));
  });

  it('refuses a provider under another name, and takes it under its own', () => {
    expect(() => register(anyProvider({ name: 'cloud' }), 'sky')).toThrow(new Error('The provider is named "cloud", not "sky"'));

    const registry = new ProviderRegistry();
    registry.register(() => anyProvider({ name: 'cloud' }), 'cloud');
    expect(registry.has('cloud')).toBe(true);
  });

  it('refuses an instance of a run that is no provider', () => {
    const given: unknown[] = [anyProvider({ name: 'cloud' }), undefined];
    const registry = new ProviderRegistry();
    registry.register(() => given.shift() as Provider);

    expect(() => registry.create('cloud')).toThrow('A provider is an object, which is a bug in the provider that gave none');
  });

  const disk = (parts: Partial<Provider> = {}) =>
    anyProvider({ name: 'cloud', resources: ['cloud_disk', 'cloud_net'], dataSources: ['cloud_zone'], importable: ['cloud_disk'], importResource: async () => null, ...parts });

  it.each([
    ['its name', disk({ name: 'sky' }), 'The provider "cloud" made for a run is named "sky", which is a bug in the provider'],
    [
      'its resources',
      disk({ resources: ['cloud_disk'] }),
      'The provider "cloud" made for a run has other type names in "resources" than when it was registered, which is a bug in the provider',
    ],
    [
      'its data sources',
      disk({ dataSources: [] }),
      'The provider "cloud" made for a run has other type names in "dataSources" than when it was registered, which is a bug in the provider',
    ],
    [
      'what it can import',
      disk({ importable: undefined }),
      'The provider "cloud" made for a run has other type names in "importable" than when it was registered, which is a bug in the provider',
    ],
  ])('refuses an instance of a run that differs in %s from the one registered', (_title, made, message) => {
    const given = [disk(), made];
    const registry = new ProviderRegistry();
    registry.register(() => given.shift() as Provider);

    expect(() => registry.create('cloud')).toThrow(new Error(message));
  });

  it.each([
    ['lists its types in another order', disk(), disk({ resources: ['cloud_net', 'cloud_disk'] })],
    ['gives an empty list where the one registered gave none', disk({ importable: undefined }), disk({ importable: [] })],
  ])('takes an instance of a run that %s', (_title, registered, made) => {
    const given = [registered, made];
    const registry = new ProviderRegistry();
    registry.register(() => given.shift() as Provider);

    expect(registry.create('cloud')).toBe(made);
  });
});
