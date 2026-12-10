import { jsonText } from './jsonText';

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

  child(name: string, key?: InstanceKey): ModuleAddress {
    return new ModuleAddress([...this.path, key === undefined ? { name } : { name, key }]);
  }

  isRoot(): boolean {
    return this.path.length === 0;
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

  withoutKeys(): ModuleAddress {
    return new ModuleAddress(this.path.map(({ name }) => ({ name })));
  }

  /** `module.app.module.db[0]`, and nothing at the root. */
  toString(): string {
    return this.path.map((step) => `module.${step.name}${spellKey(step.key)}`).join('.');
  }
}
