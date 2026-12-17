import { redirectTarget } from '@clay/http';
import type { Outgoing, Reply, Tls } from '@clay/http';

/** One request of a read: the first, or the one a redirect led to. */
export interface Hop {
  readonly url: URL;
  readonly request: Outgoing;
  readonly tls: Tls;
  /** How many redirects led here. */
  readonly followed: number;
  /** What is no longer sent, as a redirect led to another server; in the words of a message. */
  readonly withheld: readonly string[];
}

/** An answer a read cannot go on from, and why, in words that hold no text of the server. */
export interface Stop {
  readonly why: string;
  readonly to?: URL;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export const MOST_REDIRECTS = 10;

/** Any other header may hold a secret, whatever its name. */
const HARMLESS = new Set(['accept', 'accept-language', 'user-agent']);

const isHttps = ({ protocol }: URL) => protocol === 'https:';

/** The step to https at the ports both take by default is the same server, now encrypted; the step back is refused before. */
export const isSameServer = (from: URL, to: URL) => from.origin === to.origin || (from.hostname === to.hostname && from.port === '' && to.port === '');

/** The request as another server may see it. */
function forAnother({ request, tls, withheld }: Hop): Pick<Hop, 'request' | 'tls' | 'withheld'> {
  const { client, ...trust } = tls;
  const harmless = Object.entries(request.headers).filter(([name]) => HARMLESS.has(name.toLowerCase()));
  const kept = harmless.length < Object.keys(request.headers).length ? ['all of "request_headers"'] : [];

  return {
    request: { ...request, headers: Object.fromEntries(harmless) },
    tls: trust,
    withheld: [...withheld, ...kept, ...(client === undefined ? [] : ['"client_certificate_pem"'])],
  };
}

function refusedStep({ url, request, followed }: Hop, to: URL): string | undefined {
  if (request.method === 'POST') return 'Clay follows no redirect of a POST, so "url" must name where the server answers';
  if (followed === MOST_REDIRECTS) return `Clay follows ${MOST_REDIRECTS} redirects at most`;
  if (isHttps(url) && !isHttps(to)) return 'Clay follows no redirect from https to http';
  if (request.body !== undefined && !isSameServer(url, to)) return 'that is another server, and Clay sends "request_body" only to the one "url" names';

  return undefined;
}

/** Where an answer outside 2xx leads: the next request, or a stop. */
export function after(hop: Hop, { status, headers }: Pick<Reply, 'status' | 'headers'>): Hop | Stop {
  if (!REDIRECTS.has(status)) return { why: '' };

  const to = redirectTarget(hop.url, headers.location);
  if (to === undefined) return { why: 'it names no web address to go on to' };

  const why = refusedStep(hop, to);
  if (why !== undefined) return { why, to };

  return { ...hop, ...(isSameServer(hop.url, to) ? {} : forAnother(hop)), url: to, followed: hop.followed + 1 };
}
