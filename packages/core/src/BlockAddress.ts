import { Module } from './Module';

/** A resource block as the configuration writes it, `module.app.local_file.a`: every instance of it, in every instance of its module. */
export class BlockAddress {
  constructor(
    readonly module: Module,
    readonly resourceType: string,
    readonly name: string
  ) {}

  toString(): string {
    return this.module.qualify(`${this.resourceType}.${this.name}`);
  }
}
