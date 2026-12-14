import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';
import fs from 'node:fs/promises';
import path from 'node:path';

import { quoting } from '../failing';
import { missing } from '../missing';

/** What a failed read quotes. */
const QUOTES = ['path'];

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
    return await quoting(this.kit, QUOTES, () => this.readFile(inputs.path as string));
  }

  private async readFile(filePath: string): Promise<Record<string, unknown>> {
    try {
      return { content: await fs.readFile(path.resolve(this.root, filePath), 'utf8') };
    } catch (error) {
      if (missing(error)) throw new this.kit.Refusal(`local_file cannot read "${filePath}": there is no such file`, { quotes: QUOTES, cause: error });

      throw error;
    }
  }
}
