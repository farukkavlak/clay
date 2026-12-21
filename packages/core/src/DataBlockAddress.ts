import { Module } from './Module';

/** A data source block as the configuration writes it: every instance of it, in every instance of its module. */
export class DataBlockAddress {
  constructor(
    readonly module: Module,
    readonly type: string,
    readonly name: string
  ) {}
}
