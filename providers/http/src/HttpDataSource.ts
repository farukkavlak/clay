import { HandshakeFailed, NoReply, RETRY_NAMES } from '@clay/http';
import type { Outgoing, Retry } from '@clay/http';
import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';

import { Answer, Client, isSuccess, textIn, triedOf, urlOf } from './Client';
import { checkHeader } from './headers';
import { retryIn } from './retrySettings';

const METHODS = new Set(['GET', 'HEAD', 'POST']);

const URL_SETTING = 'http "url"';

const named = (name: string) => `http "${name}"`;

/** What a failed read quotes of the block; the rest is the status, the server's text or a connection code. */
const QUOTES = ['method', 'url'];

function refused({ Refusal }: ProviderKit, method: string, url: URL, { status, headers: { location }, tries }: Answer): Error {
  const redirect = status >= 300 && status < 400 ? `${location ? ` to ${location}` : ''}; Clay follows no redirect, so "url" must name where the server answers` : '';

  return new Refusal(`${method} ${url.href} answered ${status}${triedOf(tries)}${redirect}`, { quotes: QUOTES });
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
      // A server may give back what it was sent.
      response_body: { type: types.string, computed: true, sensitiveWith: ['request_body'] },
      response_headers: { type: types.map(types.string), computed: true, sensitiveWith: ['request_body'] },
      ...Object.fromEntries(RETRY_NAMES.map((name) => [name, { type: types.number }])),
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    const { kit } = this;
    const { url, method, request_headers: headers } = inputs;
    if (typeof url === 'string') urlOf(kit, url, 'url', URL_SETTING);
    retryIn(kit, inputs, named);
    if (typeof method === 'string' && !METHODS.has(method)) throw new kit.Refusal(`http "method" is ${JSON.stringify(method)}; it takes GET, HEAD or POST`, { quotes: ['method'] });
    if (headers !== null && typeof headers === 'object' && !kit.isUnknown(headers))
      for (const [name, value] of Object.entries(headers)) checkHeader(kit, name, value, 'request_headers', 'http "request_headers"');
  }

  async read(inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = urlOf(this.kit, inputs.url as string, 'url', URL_SETTING);
    const method = (inputs.method as string | null | undefined) ?? 'GET';
    const headers = (inputs.request_headers as Record<string, string> | null | undefined) ?? {};
    const body = (inputs.request_body as string | null | undefined) ?? undefined;

    const reply = await this.answer(url, { method, headers, body }, retryIn(this.kit, inputs, named));
    if (!isSuccess(reply.status)) throw refused(this.kit, method, url, reply);

    return { status_code: this.kit.ExactNumber.parse(String(reply.status)), response_body: textIn(reply.body), response_headers: reply.headers };
  }

  /** A POST is tried again only after a 429, as the server may have acted on the first. */
  private async answer(url: URL, request: Outgoing, retry: Retry): Promise<Answer> {
    try {
      return await this.client.send(url, request, { retry, repeatable: request.method !== 'POST' });
    } catch (error) {
      if (error instanceof NoReply || error instanceof HandshakeFailed) throw new this.kit.Refusal(error.message, { quotes: QUOTES, cause: error });
      throw error;
    }
  }
}
