import { Address } from './Address';
import { Module } from './Module';

/** A resource block as the configuration writes it, `module.app.local_file.a`: every instance of it, in every instance of its module. */
export class BlockAddress {
  constructor(
    readonly module: Module,
    readonly type: string,
    readonly name: string
  ) {}

  /** The instance a read as written stands in for every instance, with no key on it or on its module. */
  unkeyed(): Address {
    return new Address(this.module.unkeyed(), this.type, this.name);
  }

  toString(): string {
    return this.module.qualify(`${this.type}.${this.name}`);
  }
}
