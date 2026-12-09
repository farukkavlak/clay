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

/** Undefined where the request is not tried again: the tries are used up, another would be answered the same, or the server asks for a longer wait than the longest. */
function waitAfter(retry: Retry, tried: number, reply: Reply | NoReply, now: number): number | undefined {
  if (tried > retry.max) return undefined;
  if (reply instanceof NoReply) return backoff(retry, tried);
  if (!passing(reply.status)) return undefined;

  const asked = askedWait(reply.headers['retry-after'] ?? null, now);
  if (asked === undefined) return backoff(retry, tried);
  return asked <= retry.waitMax ? asked : undefined;
}

/** Tries until a reply is not worth another try; a try with no answer is tried again too. */
export async function tryAgain(url: URL, request: Outgoing, retry: Retry, tls: Tls, sleep: Sleep): Promise<Tried> {
  for (let tried = 1; ; tried += 1) {
    const reply = await tryOnce(url, request, retry.timeout, tls);
    const wait = waitAfter(retry, tried, reply, Date.now());
    if (wait === undefined) return { reply, tries: tried };

    await sleep(wait * 1000);
  }
}
