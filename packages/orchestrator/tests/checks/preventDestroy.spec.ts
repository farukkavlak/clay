import { emptyState } from '@clay/core';
import { describe, expect, it } from 'vitest';

import { checkPreventDestroy } from '../../src/checks/preventDestroy';

describe('checkPreventDestroy', () => {
  it('refuses as a bug a delete of an object the state does not hold', () => {
    expect(() => checkPreventDestroy([{ type: 'DELETE', resourceType: 'rec', name: 'a' }], [], emptyState())).toThrow(/^the state holds no object at rec\.a, which is a bug$/);
  });
});
