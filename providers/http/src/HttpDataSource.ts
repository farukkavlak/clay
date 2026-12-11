import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';

import { Client, isSuccess, textIn, urlOf } from './Client';
import { checkHeader } from './headers';

const METHODS = new Set(['GET', 'HEAD', 'POST']);

const URL_SETTING = 'http "url"';

function refused(method: string, url: URL, status: number, location: string | undefined): Error {
  const redirect = status >= 300 && status < 400 ? `${location ? ` to ${location}` : ''}; Clay follows no redirect, so "url" must name where the server answers` : '';

  return new Error(`${method} ${url.href} answered ${status}${redirect}`);
}

/** Reads what an address answers; an answer outside 2xx fails the read, so a page of errors never stands for the value. */
export class HttpDataSource implements DataSourceHandler {
  constructor(
    private readonly kit: ProviderKit,
    private readonly client: Client
  ) {}

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      url: { type: types.string, required: true },
      method: { type: types.string },
      request_headers: { type: types.map(types.string) },
      request_body: { type: types.string },
      status_code: { type: types.number, computed: true },
      response_body: { type: types.string, computed: true },
      response_headers: { type: types.map(types.string), computed: true },
    };
  }

  async validate({ url, method, request_headers: headers }: Record<string, unknown>): Promise<void> {
    const { kit } = this;
    if (typeof url === 'string') urlOf(kit, url, 'url', URL_SETTING);
    if (typeof method === 'string' && !METHODS.has(method)) throw new kit.Refusal(`http "method" is ${JSON.stringify(method)}; it takes GET, HEAD or POST`, { quotes: ['method'] });
    if (headers !== null && typeof headers === 'object' && !kit.isUnknown(headers))
      for (const [name, value] of Object.entries(headers)) checkHeader(kit, name, value, 'request_headers', 'http "request_headers"');
  }

  async read(inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = urlOf(this.kit, inputs.url as string, 'url', URL_SETTING);
    const method = (inputs.method as string | null | undefined) ?? 'GET';
    const headers = (inputs.request_headers as Record<string, string> | null | undefined) ?? {};
    const body = (inputs.request_body as string | null | undefined) ?? undefined;

    const reply = await this.client.send(url, { method, headers, body });
    if (!isSuccess(reply.status)) throw refused(method, url, reply.status, reply.headers.location);

    return { status_code: this.kit.ExactNumber.parse(String(reply.status)), response_body: textIn(reply.body), response_headers: reply.headers };
  }
}
