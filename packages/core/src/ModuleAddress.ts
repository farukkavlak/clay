import { jsonText } from './jsonText';
import { Module } from './Module';

/** A number under `count`, a string under `for_each`. */
export type InstanceKey = number | string;

export function isInstanceKey(value: unknown): value is InstanceKey {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

/** `[0]` or `["a"]`, nothing with no key. */
export function spellKey(key: InstanceKey | undefined): string {
  return key === undefined ? '' : `[${jsonText(key)}]`;
}

export interface ModuleStep {
  name: string;
  key?: InstanceKey;
}

export function isModulePath(value: unknown): value is ModuleStep[] {
  return (
    Array.isArray(value) &&
    value.every((step: unknown) => {
      if (typeof step !== 'object' || step === null) return false;

      const { name, key } = step as Record<string, unknown>;
      return typeof name === 'string' && (key === undefined || isInstanceKey(key));
    })
  );
}

export class ModuleAddress {
  static readonly root = new ModuleAddress([]);

  public readonly path: readonly ModuleStep[];

  constructor(path: readonly ModuleStep[]) {
    this.path = path;
  }

  /** The instance a read as written stands in for every instance of `module`: no call has a key, so what reads one is unknown. */
  static unkeyed(module: Module): ModuleAddress {
    return new ModuleAddress(module.calls.map((name) => ({ name })));
  }

  child(name: string, key?: InstanceKey): ModuleAddress {
    return new ModuleAddress([...this.path, key === undefined ? { name } : { name, key }]);
  }

  isRoot(): boolean {
    return this.path.length === 0;
  }

  /** How many calls deep it is; the root is 0. */
  get depth(): number {
    return this.path.length;
  }

  /** The key of this module instance; the root and a call with no count or for_each have none. */
  get key(): InstanceKey | undefined {
    return this.path.at(-1)?.key;
  }

  /** The module `depth` calls deep that this one sits in, or this one where it is no deeper. */
  upTo(depth: number): ModuleAddress {
    return new ModuleAddress(this.path.slice(0, depth));
  }

  /** The calls past the first `depth`, as seen from the module that deep. */
  below(depth: number): ModuleAddress {
    return new ModuleAddress(this.path.slice(depth));
  }

  /** The module instance whose call made this one. */
  get caller(): ModuleAddress {
    return this.call().caller;
  }

  /** The name of the call that made this module. */
  get name(): string {
    return this.call().step.name;
  }

  private call(): { caller: ModuleAddress; step: ModuleStep } {
    const step = this.path.at(-1);
    if (step === undefined) throw new Error('the root module has no call, which is a bug');

    return { caller: new ModuleAddress(this.path.slice(0, -1)), step };
  }

  /** Every instance of its call: `module.a.module.b` for `module.a.module.b[0]`. */
  withoutKey(): ModuleAddress {
    return this.caller.child(this.name);
  }

  /** The module every instance of this one is made from. */
  module(): Module {
    return new Module(this.path.map(({ name }) => name));
  }

  withoutKeys(): ModuleAddress {
    return new ModuleAddress(this.path.map(({ name }) => ({ name })));
  }

  /** `name` as this module holds it: `module.app.x` for `x`, and `x` itself at the root. */
  qualify(name: string): string {
    return this.isRoot() ? name : `${this}.${name}`;
  }

  /** `module.app.module.db[0]`, and nothing at the root. */
  toString(): string {
    return this.path.map((step) => `module.${step.name}${spellKey(step.key)}`).join('.');
  }
}
