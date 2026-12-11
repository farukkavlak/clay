import { BackendBlock, parseModule } from '@clay/parser';
import { OpenRequest, StateStore, TextStore } from '@clay/provider';

import { PackageStores } from '../src';

/** The texts of every bucket, by bucket and key; bytes where a test needs some that are not UTF-8. */
export type MemoryTexts = Map<string, string | Buffer>;

const storedOf = (bytes: Buffer) => ({ bytes, version: `v:${bytes.toString('hex')}` });

export class MemoryStore implements TextStore {
  readonly name: string = 'Memory';

  constructor(
    private readonly texts: MemoryTexts,
    private readonly bucket: string
  ) {}

  place(key: string): string {
    return `memory://${this.bucket}/${key}`;
  }

  tooLong(key: string): string | undefined {
    return key.length > 60 ? `a key of ${key.length} characters, and Memory takes 60 at most` : undefined;
  }

  async get(key: string) {
    const text = this.texts.get(`${this.bucket}/${key}`);
    return text === undefined ? undefined : storedOf(Buffer.from(text));
  }

  async put(key: string, text: string) {
    this.texts.set(`${this.bucket}/${key}`, text);
  }

  async putIfAbsent(key: string, text: string) {
    if (this.texts.has(`${this.bucket}/${key}`)) return 'present' as const;

    await this.put(key, text);
    return 'written' as const;
  }

  async delete(key: string) {
    this.texts.delete(`${this.bucket}/${key}`);
  }

  async deleteVersion(key: string, version: string) {
    const stored = await this.get(key);
    if (stored?.version !== version) return { raced: new Error(`${key} changed`) };

    await this.delete(key);
    return 'deleted' as const;
  }

  async *list(prefix: string) {
    const start = `${this.bucket}/`;
    const keys = [...this.texts.keys()].filter((key) => key.startsWith(`${start}${prefix}`));
    yield keys.map((key) => ({ key: key.slice(start.length), size: this.texts.get(key)!.length }));
  }
}

export const memoryStore = (open: (request: OpenRequest) => TextStore): StateStore => ({
  settings: { bucket: { type: 'text', required: true }, mode: { type: 'text' }, fast: { type: 'flag', default: false }, site: { type: 'url' } },
  secrets: { token: 'CLOUD_TOKEN' },
  open,
});

/** What a package with one store gives. */
export const packageStores = (stores: unknown): PackageStores => ({ package: 'clay-cloud', stores, guard: (work) => work() });

export const memoryStores = (texts: MemoryTexts): PackageStores => packageStores({ bucket: memoryStore(({ values }) => new MemoryStore(texts, values.bucket as string)) });

export const storeBlock = (body: string, name = 'bucket') =>
  parseModule([{ file: 'main.clay', content: `clay {\n  backend "cloud" "${name}" {\n    ${body}\n  }\n}` }])[0] as BackendBlock;
