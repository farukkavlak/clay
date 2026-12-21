import { Module } from './Module';

/** A resource block as the configuration writes it, `module.app.local_file.a`: every instance of it, in every instance of its module. */
export class BlockAddress {
  constructor(
    private readonly module: Module,
    private readonly type: string,
    private readonly name: string
  ) {}

  toString(): string {
    return this.module.qualify(`${this.type}.${this.name}`);
  }
}
