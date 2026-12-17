import { isUtf8 } from 'node:buffer';

import { RETRY_NAMES, shownAddress } from '@clay/http';
import type { Retry } from '@clay/http';
import type { DataSourceHandler, ProviderKit, Schema } from '@clay/provider';

import { Answer, Client, isSuccess, isUnanswered, textIn, triedOf, urlOf } from './Client';
import { checkHeader, hasAuthorization } from './headers';
import { after, isSameServer } from './redirects';
import type { Hop, Stop } from './redirects';
import { retryIn } from './retrySettings';
import { stringsOf } from './stringsOf';
import { knownTls, tlsIn } from './tls';

const METHODS = new Set(['GET', 'HEAD', 'POST']);

const URL_SETTING = 'http "url"';

const named = (name: string) => `http "${name}"`;

const TLS_PLACE = { named, addresses: ['url'] };

/** What a failed read quotes of the block; the rest is the status or a connection code. */
const QUOTES = ['method', 'url'];

/** All a request sends of the block, which a server may give back in where it redirects to. */
const SENT = [...QUOTES, 'request_headers', 'request_body', 'client_certificate_pem'];

/** What follows the failure, as why Clay went no further, or what it no longer sent, which the server may have asked for. */
function noteOf({ withheld }: Hop, why: string): string {
  if (why !== '') return `; ${why}`;

  return withheld.length === 0 ? '' : `; Clay no longer sent ${withheld.join(' or ')}, as the redirect led to another server`;
}

/** Credentials go in a setting only where the server asked is the one they are sent to; elsewhere Clay leaves them out. */
function unauthorized(start: URL, { url, request, withheld }: Hop): string {
  if (withheld.length > 0 || !isSameServer(start, url)) return '';

  return hasAuthorization(request.headers) ? 'the server refuses the Authorization header in "request_headers"' : 'the server asks for credentials, which go in "request_headers"';
}

/** `what` came of the request at `hop`. The shorter reason leaves out the addresses a server chose. */
function failed({ Refusal }: ProviderKit, start: URL, hop: Hop, what: string, { why, to }: Stop, cause?: Error): Error {
  const asked = `${hop.request.method} ${start.href}`;
  const at = (place: string) => (hop.followed === 0 ? asked : `${asked} was redirected, and ${place}`);
  const note = noteOf(hop, why);
  const shorter = new Refusal(`${at('the address it led to')} ${what}${note}`, { quotes: QUOTES, cause });
  if (hop.followed === 0 && to === undefined) return shorter;

  const towards = to === undefined ? '' : ` to ${shownAddress(to)}`;
  return new Refusal(`${at(shownAddress(hop.url))} ${what}${towards}${note}`, { quotes: SENT, shorter, cause });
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
      ca_certificate_pem: { type: types.string },
      client_certificate_pem: { type: types.string },
      client_key_pem: { type: types.string, sensitive: true },
      status_code: { type: types.number, computed: true },
      // A server may give back what it was sent.
      response_body: { type: types.string, computed: true, sensitiveWith: ['request_body'] },
      response_body_base64: { type: types.string, computed: true, sensitiveWith: ['request_body'] },
      response_headers: { type: types.map(types.string), computed: true, sensitiveWith: ['request_body'] },
      ...Object.fromEntries(RETRY_NAMES.map((name) => [name, { type: types.number }])),
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    const { kit } = this;
    const { url, method, request_headers: headers } = inputs;
    if (typeof url === 'string') urlOf(kit, url, 'url', URL_SETTING);
    retryIn(kit, inputs, named);
    tlsIn(kit, inputs, TLS_PLACE);
    if (typeof method === 'string' && !METHODS.has(method)) throw new kit.Refusal(`http "method" is ${JSON.stringify(method)}; it takes GET, HEAD or POST`, { quotes: ['method'] });
    if (headers !== null && typeof headers === 'object' && !kit.isUnknown(headers))
      for (const [name, value] of Object.entries(headers)) checkHeader(kit, name, value, 'request_headers', 'http "request_headers"');
  }

  async read(inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = urlOf(this.kit, inputs.url as string, 'url', URL_SETTING);
    const method = (inputs.method as string | null | undefined) ?? 'GET';
    const headers = stringsOf((inputs.request_headers as Record<string, unknown> | null | undefined) ?? {});
    const body = (inputs.request_body as string | null | undefined) ?? undefined;

    const tls = knownTls(this.kit, inputs, TLS_PLACE);
    const reply = await this.follow({ url, request: { method, headers, body }, tls, followed: 0, withheld: [] }, retryIn(this.kit, inputs, named));

    return {
      status_code: this.kit.ExactNumber.parse(String(reply.status)),
      // Text decoding would put U+FFFD in place of each byte that is not UTF-8.
      response_body: isUtf8(reply.body) ? textIn(reply.body) : null,
      response_body_base64: reply.body.toString('base64'),
      response_headers: reply.headers,
    };
  }

  /** Each address gets its own tries, so one that fails for a moment does not start the way again. */
  private async follow(first: Hop, retry: Retry): Promise<Answer> {
    let hop = first;
    for (;;) {
      const answer = await this.answer(first.url, hop, retry);
      if (isSuccess(answer.status)) return answer;

      const next = after(hop, answer);
      if ('why' in next) {
        const stop = answer.status === 401 ? { why: unauthorized(first.url, hop) } : next;
        throw failed(this.kit, first.url, hop, `answered ${answer.status}${triedOf(answer.tries)}`, stop);
      }
      hop = next;
    }
  }

  private async answer(start: URL, hop: Hop, retry: Retry): Promise<Answer> {
    const { url, request, tls } = hop;
    try {
      // A POST is tried again only after a 429, as the server may have acted on the first.
      return await this.client.send(url, request, { retry, repeatable: request.method !== 'POST', tls });
    } catch (error) {
      // The message starts with the method and the whole address, which a server may have chosen.
      if (isUnanswered(error)) throw failed(this.kit, start, hop, error.message.slice(`${request.method} ${url.href} `.length), { why: '' }, error);
      throw error;
    }
  }
}
