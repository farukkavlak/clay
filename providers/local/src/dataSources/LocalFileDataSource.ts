import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';
import fs from 'node:fs/promises';
import path from 'node:path';

import { missing } from '../missing';

export class LocalFileDataSource implements DataSourceHandler {
  constructor(
    private readonly kit: ProviderKit,
    private readonly root: string
  ) {}

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      path: { type: types.string, required: true },
      content: { type: types.string, computed: true },
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    if (inputs.path === '') throw new this.kit.Refusal('local_file "path" must not be empty');
  }

  async read(inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const filePath = inputs.path as string;

    try {
      return { content: await fs.readFile(path.resolve(this.root, filePath), 'utf8') };
    } catch (error) {
      if (missing(error)) throw new Error(`local_file cannot read "${filePath}": there is no such file`, { cause: error });

      throw error;
    }
  }
}
