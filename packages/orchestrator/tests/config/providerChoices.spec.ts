import { ModuleAddress } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { rootAliases } from '../../src/config/providerChoices';
import { moduleBlock } from '../ast';

const root = ModuleAddress.root;
const cfg = () => 'cfg';

describe('rootAliases', () => {
  it('refuses an alias no call passes, which the checks before it refuse', () => {
    const inRoot = rootAliases([{ address: root, program: [moduleBlock('m', {})] }]);

    expect(() => inRoot(root.child('m'), cfg, 'west')).toThrow('module.m names provider "cfg" alias "west", which no call passes it, which is a bug');
  });

  it('refuses a module no call makes', () => {
    const inRoot = rootAliases([{ address: root, program: [] }]);

    expect(() => inRoot(root.child('m'), cfg, undefined)).toThrow('no call makes module.m, which is a bug');
  });
});
