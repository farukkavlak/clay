import { NoReply, Tls, trusted, tryOnce } from '@clay/http';
import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';
import { validateHeaderName, validateHeaderValue } from 'node:http';

const METHODS = new Set(['GET', 'HEAD', 'POST']);

/** Seconds one request may take, its body read whole. */
const TIMEOUT = 30;

/** What Node throws for a header name that is no token, and for a value with a character a header cannot hold. */
const INVALID_HEADER = new Set(['ERR_INVALID_HTTP_TOKEN', 'ERR_INVALID_CHAR']);

const isInvalidHeader = (error: unknown) => error instanceof TypeError && INVALID_HEADER.has((error as NodeJS.ErrnoException).code ?? '');

function checkHeader(name: string, value: unknown): void {
  try {
    validateHeaderName(name);
    if (typeof value === 'string') validateHeaderValue(name, value);
  } catch (error) {
    if (isInvalidHeader(error)) throw new Error(`http "request_headers": ${(error as Error).message}`, { cause: error });

    throw error;
  }
}

function urlOf(text: string): URL {
  if (!URL.canParse(text)) throw new Error(`http "url" is ${JSON.stringify(text)}, which is no address`);

  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`http "url" is ${JSON.stringify(text)}; it takes an http or https address`);

  return url;
}

function refused(method: string, url: URL, status: number, location: string | undefined): Error {
  const redirect = status >= 300 && status < 400 ? `${location ? ` to ${location}` : ''}; Clay follows no redirect, so "url" must name where the server answers` : '';

  return new Error(`${method} ${url.href} answered ${status}${redirect}`);
}

/** Reads what an address answers; an answer outside 2xx fails the read, so a page of errors never stands for the value. */
export class HttpDataSource implements DataSourceHandler {
  private readonly tls: Tls = { ca: trusted(), untrusted: '; name the CA that signed its certificate in NODE_EXTRA_CA_CERTS' };

  constructor(private readonly kit: ProviderKit) {}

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
    const { isUnknown } = this.kit;
    if (typeof url === 'string') urlOf(url);
    if (typeof method === 'string' && !METHODS.has(method)) throw new Error(`http "method" is ${JSON.stringify(method)}; it takes GET, HEAD or POST`);
    if (headers !== null && typeof headers === 'object' && !isUnknown(headers)) for (const [name, value] of Object.entries(headers)) checkHeader(name, value);
  }

  async read(inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = urlOf(inputs.url as string);
    const method = (inputs.method as string | null | undefined) ?? 'GET';
    const headers = (inputs.request_headers as Record<string, string> | null | undefined) ?? {};
    const body = (inputs.request_body as string | null | undefined) ?? undefined;

    const reply = await tryOnce(url, { method, headers, body }, TIMEOUT, this.tls);
    if (reply instanceof NoReply) throw reply;
    if (reply.status < 200 || reply.status >= 300) throw refused(method, url, reply.status, reply.headers.location);

    return { status_code: this.kit.ExactNumber.parse(String(reply.status)), response_body: reply.body, response_headers: reply.headers };
  }
}
