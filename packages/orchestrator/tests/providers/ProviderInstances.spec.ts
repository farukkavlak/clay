import { describe, expect, it } from 'vitest';

import { Limit } from '../../src/providers/Limit';
import { ProviderInstances } from '../../src/providers/ProviderInstances';
import { ProviderRegistry } from '../../src/providers/ProviderRegistry';
import { DEFAULT_PARALLELISM } from '../../src/run/parallelism';
import { anyProvider } from '../providers';
import { tableOf } from '../schemas';

// Nothing of it is asked.
const make = () => anyProvider({ name: 'p', resources: ['p_thing'] });

describe('ProviderInstances', () => {
  // The walk configures a provider before every block of its types, so this is never met unless the graph is wrong.
  it('refuses a provider asked before it is configured', () => {
    const registry = new ProviderRegistry();
    registry.register(make);

    expect(() => new ProviderInstances(registry, tableOf([], 'provider'), new Limit(DEFAULT_PARALLELISM)).get({ resourceType: 'p_thing', alias: undefined })).toThrow(
      'provider "p" is asked before it is configured, which is a bug in Clay'
    );
  });
});
