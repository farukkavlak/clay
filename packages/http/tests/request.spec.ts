import { getCACertificates } from 'node:tls';
import { describe, expect, it } from 'vitest';

import { trusted } from '../src';

describe('the CAs an https request trusts', () => {
  it('are those of the system store too, beside the ones Node brings', () => {
    const system = getCACertificates('system');

    expect(system.length).toBeGreaterThan(0);
    expect(trusted()()).toEqual(expect.arrayContaining([...getCACertificates('default'), ...system]));
  });
});
