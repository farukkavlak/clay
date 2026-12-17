import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';
import fs from 'node:fs/promises';
import path from 'node:path';

import { missing } from '../missing';
import { onFile } from '../onFile';
import { textOf } from '../textOf';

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
      content_base64: { type: types.string, computed: true },
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    if (inputs.path === '') throw new this.kit.Refusal('local_file "path" must not be empty');
  }

  async read(inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const written = inputs.path as string;
    const absolute = path.resolve(this.root, written);

    return await onFile(this.kit, { failed: 'local_file cannot read', written, absolute, quotes: QUOTES }, () => this.readFile(written, absolute));
  }

  private async readFile(written: string, absolute: string): Promise<Record<string, unknown>> {
    try {
      const bytes = await fs.readFile(absolute);

      return { content: textOf(bytes), content_base64: bytes.toString('base64') };
    } catch (error) {
      if (missing(error)) throw new this.kit.Refusal(`local_file cannot read ${JSON.stringify(written)}: there is no such file`, { quotes: QUOTES, cause: error });

      throw error;
    }
  }
}
