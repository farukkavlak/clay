import { ExpectedError } from '@clay/core';
import { Orchestrator } from '@clay/orchestrator';
import { ConfigError } from '@clay/parser';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PackagedProvider, registerPackaged } from '../src/providerPackages';

const position = { file: 'main.clay', line: 2, column: 17 };
const packaged = { named: { provider: { value: 'cloud', position }, package: { value: 'clay-cloud', position } }, make: () => ({}) } as unknown as PackagedProvider;

function registerFailing(error: Error): void {
  vi.spyOn(Orchestrator.prototype, 'registerProvider').mockImplementation(() => {
    throw error;
  });
  registerPackaged(Orchestrator.prototype, packaged, { root: '/' });
}

describe('registerPackaged', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('places a refusal of the provider where its package is named', () => {
    expect(() => {
      registerFailing(new ExpectedError('A provider has no name'));
    }).toThrow(new ConfigError('package "clay-cloud": A provider has no name', position));
  });

  it('leaves a bug in Clay as it is', () => {
    const bug = new TypeError('x is undefined');

    expect(() => {
      registerFailing(bug);
    }).toThrow(bug);
  });
});
