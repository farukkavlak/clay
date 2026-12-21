/** A module as the configuration writes it, `module.app.module.db`: the calls that lead to it, with no instance key. */
export class Module {
  constructor(private readonly calls: readonly string[]) {}

  /** `module.app.module.db`, and nothing at the root. */
  toString(): string {
    return this.calls.map((name) => `module.${name}`).join('.');
  }
}
