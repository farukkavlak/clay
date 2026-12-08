import { NoReply, trusted, tryOnce } from '@clay/http';
import type { Reply, Tls } from '@clay/http';

/** Seconds one request may take, its body read whole. */
const TIMEOUT = 30;

/** Sends one request; a request with no answer fails, and the status is the caller's to judge. */
export class Client {
  private readonly tls: Tls = { ca: trusted(), untrusted: '; name the CA that signed its certificate in NODE_EXTRA_CA_CERTS' };

  async send(method: string, url: URL, headers: Record<string, string>, body?: string): Promise<Reply> {
    const reply = await tryOnce(url, { method, headers, body }, TIMEOUT, this.tls);
    if (reply instanceof NoReply) throw reply;

    return reply;
  }
}

export const isSuccess = (status: number) => status >= 200 && status < 300;

/** `named` is how a message names the setting, as `http "url"`. */
export function urlOf(text: string, named: string): URL {
  if (!URL.canParse(text)) throw new Error(`${named} is ${JSON.stringify(text)}, which is no address`);

  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${named} is ${JSON.stringify(text)}; it takes an http or https address`);

  return url;
}
