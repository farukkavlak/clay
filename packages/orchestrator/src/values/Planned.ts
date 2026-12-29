import { AttributePath, isUnknown } from '@clay/provider';
import { Address } from '@clay/core';

import { Versions } from './Versions';
import { resourceBlockIn } from '../keys';

export interface PlannedInstance {
  known: Record<string, unknown>;
  later: Set<string>;
  sensitive: readonly AttributePath[];
  /** False where only which parts are sensitive changes, so a data source that reads it can still be read at plan. */
  changes: boolean;
}

/** Planned values by address, so a reference reads what the plan will make. An apply reads state, so it plans nothing. */
export class Planned {
  private readonly instances = new Map<string, PlannedInstance>();

  constructor(private readonly versions: Versions) {}

  set(address: Address, after: Record<string, unknown>, sensitive: readonly AttributePath[], changes: boolean): void {
    const entries = Object.entries(after);
    const known = Object.fromEntries(entries.filter(([, value]) => !isUnknown(value)));
    const later = new Set(entries.filter(([, value]) => isUnknown(value)).map(([name]) => name));

    this.instances.set(address.toString(), { known, later, sensitive, changes });
    this.versions.changed(resourceBlockIn(address));
  }

  get(address: string): PlannedInstance | undefined {
    return this.instances.get(address);
  }
}
