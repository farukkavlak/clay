import { NoReply, Outgoing, Reply, Tls, tryOnce } from './request';

/** How a request is taken again: the waits and the timeout in seconds. */
export interface Retry {
  /** Tries after the first. */
  readonly max: number;
  readonly waitMin: number;
  readonly waitMax: number;
  /** How long one try may take, its body read whole. */
  readonly timeout: number;
}

/** What a retry setting takes, and its default. */
export interface RetryLimit {
  readonly fallback: number;
  readonly least: number;
  readonly most: number;
  readonly unit: string;
}

/** By the name a block writes. Terraform's defaults for its http backend, and a timeout it does not have, so a server that never answers cannot hold a run. */
export const RETRY_LIMITS: Readonly<Record<string, RetryLimit>> = {
  retry_max: { fallback: 2, least: 0, most: 100, unit: 'tries' },
  retry_wait_min: { fallback: 1, least: 0, most: 3600, unit: 'seconds' },
  retry_wait_max: { fallback: 30, least: 0, most: 3600, unit: 'seconds' },
  timeout: { fallback: 30, least: 1, most: 3600, unit: 'seconds' },
};

export const RETRY_NAMES = Object.keys(RETRY_LIMITS);

/** The last try's reply, and how many there were. */
export interface Tried {
  readonly reply: Reply | NoReply;
  readonly tries: number;
}

export type Sleep = (ms: number) => Promise<void>;

/** A 501 says the server has no such method, which another try does not change. */
const passing = (status: number) => status === 429 || (status >= 500 && status !== 501);

/** The shortest wait, doubled after each try, up to the longest. */
const backoff = ({ waitMin, waitMax }: Retry, tried: number) => Math.min(waitMin * 2 ** (tried - 1), waitMax);

/** What `Retry-After` asks for, in seconds or as an HTTP date; undefined where it says neither. */
function askedWait(header: string | null, now: number): number | undefined {
  if (header === null) return undefined;

  const text = header.trim();
  if (/^\d+$/.test(text)) return Number(text);

  // Date.parse takes "1.5" and "-1" as dates too; an HTTP date is the one form it prints back.
  const at = Date.parse(text);
  return !Number.isNaN(at) && new Date(at).toUTCString() === text ? Math.max(at - now, 0) / 1000 : undefined;
}

/**
 * Undefined where the request is not tried again: the tries are used up, another would be answered the same, or the server asks for a
 * longer wait than the longest. A request that is not repeatable may have been taken where no answer came, or a 5xx; a 429 says it was not.
 */
function waitAfter(retry: Retry, repeatable: boolean, tried: number, reply: Reply | NoReply, now: number): number | undefined {
  if (tried > retry.max) return undefined;
  if (reply instanceof NoReply) return repeatable ? backoff(retry, tried) : undefined;
  if (!(repeatable ? passing(reply.status) : reply.status === 429)) return undefined;

  const asked = askedWait(reply.headers['retry-after'] ?? null, now);
  if (asked === undefined) return backoff(retry, tried);
  return asked <= retry.waitMax ? asked : undefined;
}

/** How a request is tried. `repeatable` where sending it twice does what sending it once does. */
export interface Trying {
  readonly retry: Retry;
  readonly repeatable: boolean;
  readonly tls: Tls;
  readonly sleep: Sleep;
}

/** Tries until a reply is not worth another try. */
export async function tryAgain(url: URL, request: Outgoing, { retry, repeatable, tls, sleep }: Trying): Promise<Tried> {
  for (let tried = 1; ; tried += 1) {
    const reply = await tryOnce(url, request, retry.timeout, tls);
    const wait = waitAfter(retry, repeatable, tried, reply, Date.now());
    if (wait === undefined) return { reply, tries: tried };

    await sleep(wait * 1000);
  }
}
