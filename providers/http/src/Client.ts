import { checkedUrl, HandshakeFailed, NoReply, RETRY_LIMITS, trusted, tryAgain } from '@clay/http';
import type { Outgoing, Reply, Retry, Sleep, Tls } from '@clay/http';
import type { ProviderKit } from '@clay/provider';
import { isUtf8 } from 'node:buffer';
import { setTimeout as delay } from 'node:timers/promises';

import { refusing } from './refusing';

/** What a request was answered, after how many tries. */
export interface Answer extends Reply {
  readonly tries: number;
}

/** How a request is tried. `repeatable` where sending it twice does what sending it once does; `tls` in place of the client's own. */
export interface Tries {
  readonly retry: Retry;
  readonly repeatable: boolean;
  readonly tls?: Tls;
}

/** One try, with the default time for it. */
export const ONCE: Tries = { retry: { max: 0, waitMin: 0, waitMax: 0, timeout: RETRY_LIMITS.timeout.fallback }, repeatable: false };

export const triedOf = (tries: number) => (tries > 1 ? ` after ${tries} tries` : '');

/** Sends a request; one with no answer fails, and the status is the caller's to judge. */
export class Client {
  private readonly tls: Tls = { ca: trusted(), untrusted: '; name the CA that signed its certificate in NODE_EXTRA_CA_CERTS' };

  constructor(private readonly sleep: Sleep = delay) {}

  async send(url: URL, request: Outgoing, { retry, repeatable, tls = this.tls }: Tries = ONCE): Promise<Answer> {
    const { reply, tries } = await tryAgain(url, request, { retry, repeatable, tls, sleep: this.sleep });
    if (reply instanceof NoReply) throw new NoReply(`${reply.message}${triedOf(tries)}`, reply.cause);

    return { ...reply, tries };
  }
}

/** A request that got no answer; its message holds the method, the address and a connection code. */
export const isUnanswered = (error: unknown): error is NoReply | HandshakeFailed => error instanceof NoReply || error instanceof HandshakeFailed;

/** The decoder drops a byte order mark, and puts U+FFFD for a byte that is no UTF-8. */
export const textIn = (body: Buffer) => new TextDecoder().decode(body);

/** JSON is UTF-8, and a byte that is not would reach the state as U+FFFD. `failed` makes the error of what the answer is. */
export function jsonTextIn(body: Buffer, failed: (what: string) => Error): string {
  if (!isUtf8(body)) throw failed('a body that is not UTF-8, which JSON must be');

  return textIn(body);
}

export const isSuccess = (status: number) => status >= 200 && status < 300;

/** `setting` is the name of what holds `text`, and `named` how a message names it, as `http "url"`. */
export const urlOf = (kit: ProviderKit, text: string, setting: string, named: string): URL => checkedUrl(text, refusing(kit, named, [setting]));
