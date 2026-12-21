import { ModuleAddress } from './ModuleAddress';

/** A module as the configuration writes it, `module.app.module.db`: the calls that lead to it, with no instance key. */
export class Module {
  static readonly root = new Module([]);

  constructor(private readonly calls: readonly string[]) {}

  child(name: string): Module {
    return new Module([...this.calls, name]);
  }

  /** The instance a read as written stands in for every instance: no call has a key, so what reads one is unknown. */
  unkeyed(): ModuleAddress {
    return new ModuleAddress(this.calls.map((name) => ({ name })));
  }

  isRoot(): boolean {
    return this.calls.length === 0;
  }

  /** The module whose call made this one. */
  get caller(): Module {
    return new Module(this.call().caller);
  }

  /** The name of the call that made this module. */
  get name(): string {
    return this.call().name;
  }

  private call(): { caller: readonly string[]; name: string } {
    const name = this.calls.at(-1);
    if (name === undefined) throw new Error('the root module has no call, which is a bug');

    return { caller: this.calls.slice(0, -1), name };
  }

  /** `name` as this module holds it: `module.app.x` for `x`, and `x` itself at the root. */
  qualify(name: string): string {
    return this.isRoot() ? name : `${this}.${name}`;
  }

  /** `module.app.module.db`, and nothing at the root. */
  toString(): string {
    return this.calls.map((name) => `module.${name}`).join('.');
  }
}
