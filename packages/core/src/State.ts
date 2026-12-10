import type { InstanceKey, ModuleStep } from './ModuleAddress';
import { type AttributePath, isRecord, isType, type Type } from '@clay/provider';

/** A provisioner run before its object is destroyed, with what it is given as the last apply resolved it. */
export interface DestroyProvisioner {
  type: string;
  config: Record<string, unknown>;
  /** The steps to each sensitive part of `config`, left out where there is none. */
  sensitive?: AttributePath[];
  /** Where set, a failure lets the destroy go on. */
  onFailure?: 'continue';
}

/** Whatever the provider finds it by, such as an id, is one of its attributes. */
export interface Resource {
  resourceType: string;
  name: string;
  modulePath?: readonly ModuleStep[];
  key?: InstanceKey;
  /** The provider instance that made it, so a refresh or destroy asks the same one. Left out for the default instance. */
  alias?: string;
  attributes: Record<string, unknown>;
  /** The steps to each sensitive part of `attributes`, left out where there is none. The values themselves are held as they are. */
  sensitive?: AttributePath[];
  /** The block's flag at the last apply, so a delete is judged by it once the block is gone. */
  preventDestroy?: true;
  /** Made, but a step after its create failed, so the next plan replaces it. */
  tainted?: true;
  /** Resolved at the last apply, so they run before a destroy once the block is gone too. */
  destroyProvisioners?: DestroyProvisioner[];
  /** The blocks it read, as `covers` reads them, kept so it can be deleted before their objects once the config drops it. */
  dependencies?: string[];
}

/** Carries its type, which no schema names, so a reader can tell a set from a list. */
export interface Output {
  value: unknown;
  type: Type;
  /** Kept beside the value, so what prints a state or a plan hides it without the configuration. */
  sensitive?: true;
}

export function isOutput(output: unknown): output is Output {
  return isRecord(output) && Object.hasOwn(output, 'value') && isType(output.type) && (output.sensitive === undefined || output.sensitive === true);
}

/** An earlier object of a resource that a replace has left behind, held until its provider destroys it. */
export interface DeposedObject {
  /** As the current object had it. */
  alias?: string;
  attributes: Record<string, unknown>;
  /** The steps to each sensitive part of `attributes`, left out where there is none. */
  sensitive?: AttributePath[];
  /** Kept so it can be destroyed before what it depended on. */
  dependencies?: string[];
  /** As the current object kept them, left out where there is none or the object was tainted. */
  destroyProvisioners?: DestroyProvisioner[];
}

export interface State {
  version: number;
  /** Bumped on each write. A saved plan records it, so a state written after the plan is caught. */
  serial: number;
  /** Given once, at the first write, and kept from then on, so a saved plan is applied to no other state. Unset where no state was written yet. */
  lineage?: string;
  /** Root outputs from the last run. */
  outputs?: Record<string, Output>;
  resources: Record<string, Resource>;
  /** By the address of the resource they were left by, oldest first. Apart from `resources`: they outlive the current object, and a resource the provider no longer finds still leaves them. Left out where there are none. */
  deposed?: Record<string, DeposedObject[]>;
}

/** A state as a backend keeps it: only one not written yet has no lineage. */
export type WrittenState = State & { lineage: string };

export const isWritten = (state: State): state is WrittenState => state.lineage !== undefined;

/** Bump on any change to the shape after a release. A higher version was written by a newer Clay and is refused. */
export const STATE_VERSION = 12;

export function emptyState(): State {
  return { version: STATE_VERSION, serial: 0, resources: {} };
}
