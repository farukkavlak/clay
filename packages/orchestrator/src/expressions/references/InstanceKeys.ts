import { Address, DataAddress, InstanceKey } from '@clay/core';
import { ParsedReference, Position, spellReference, Step } from '@clay/parser';

import { Instances, repetitionOfKey } from '../../instances/Instances';
import { blockKey, Context, dataBlockIn, dataBlockKey, moduleOf, resourceBlockIn } from '../../keys';
import { ModuleInstances } from '../../instances/ModuleInstances';
import { checkHasKey, checkInRange, instanceKeyIn } from './instance';

function check(spelled: string, key: InstanceKey, keys: InstanceKey[] | undefined, has: (key: string) => boolean, position?: Position): void {
  if (typeof key === 'number') checkInRange(spelled, key, keys?.length, position);
  // Looked up, so a block with many instances is not searched on every read; the search is left to the message.
  else if (!has(key)) checkHasKey(spelled, key, keys, position);
}

/** Refuses a key the block's count or for_each does not make, since an instance not made yet would read as unknown, not missing. */
export class InstanceKeys {
  constructor(
    private readonly instances: Instances,
    private readonly modules: ModuleInstances
  ) {}

  /** Where the key is read, so one in a result a condition does not pick, or in the body of a for over nothing, is not refused. */
  of(reference: ParsedReference, context: Context, position?: Position): void {
    if (reference.kind === 'resource') this.resource(reference.type, reference.name, reference.path, context, position);
    if (reference.kind === 'data') this.data(reference.type, reference.name, reference.path, context, position);
    if (reference.kind === 'module') this.call(reference.module, reference.path, context, position);
  }

  private resource(type: string, name: string, path: Step[], context: Context, position?: Position): void {
    const resource = new Address(moduleOf(context), type, name);
    const key = instanceKeyIn(path);
    if (key === undefined || this.instances.repetitionOf(blockKey(resource.block())) !== repetitionOfKey(key)) return;

    const at = resourceBlockIn(resource);
    check(spellReference([{ name: type }, { name }]), key, this.instances.keysOf(at), (each) => this.instances.hasKey(at, each), position);
  }

  private data(type: string, name: string, path: Step[], context: Context, position?: Position): void {
    const module = moduleOf(context);
    const key = instanceKeyIn(path);
    if (key === undefined || this.instances.repetitionOf(dataBlockKey(new DataAddress(module, type, name))) !== repetitionOfKey(key)) return;

    const at = dataBlockIn(new DataAddress(module, type, name));
    check(`data.${type}.${name}`, key, this.instances.keysOf(at), (each) => this.instances.hasKey(at, each), position);
  }

  private call(module: string, path: Step[], context: Context, position?: Position): void {
    const call = moduleOf(context).child(module);
    const key = instanceKeyIn(path);
    if (key === undefined || this.modules.repetitionOf(call.module()) !== repetitionOfKey(key)) return;

    check(spellReference([{ name: 'module' }, { name: module }]), key, this.modules.keysOf(call), (each) => this.modules.hasKey(call, each), position);
  }
}
