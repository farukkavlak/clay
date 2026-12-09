import { NoReply, RETRY_LIMITS, trusted, tryAgain } from '@clay/http';
import type { Outgoing, Reply, Retry, Sleep, Tls } from '@clay/http';
import { setTimeout as delay } from 'node:timers/promises';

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

export const isSuccess = (status: number) => status >= 200 && status < 300;

/** `named` is how a message names the setting, as `http "url"`. */
export function urlOf(text: string, named: string): URL {
  if (!URL.canParse(text)) throw new Error(`${named} is ${JSON.stringify(text)}, which is no address`);

  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${named} is ${JSON.stringify(text)}; it takes an http or https address`);
  // Node would send the username and password as basic auth, and every message that names the address would print them.
  if (url.username !== '' || url.password !== '') throw new Error(`${named} holds credentials, which would be printed wherever the address is`);

  return url;
}
