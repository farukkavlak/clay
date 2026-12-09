import { ClientRequest, IncomingMessage, request as plainRequest } from 'node:http';
import { request as tlsRequest } from 'node:https';
import { getCACertificates, TLSSocket } from 'node:tls';

export interface Outgoing {
  readonly method: string;
  readonly body?: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Added to the address as it is sent, and named in no message, since it may hold a key. */
  readonly query?: Readonly<Record<string, string>>;
}

function withQuery(url: URL, query: Readonly<Record<string, string>>): URL {
  const sent = new URL(url);
  for (const [name, value] of Object.entries(query)) sent.searchParams.append(name, value);

  return sent;
}

/** What one try was answered. */
export interface Reply {
  readonly status: number;
  readonly body: string;
  /** By lowercase name; a header sent more than once is joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
}

/** A request the server gave no answer to, or whose body was cut off; another try may be answered. */
export class NoReply extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'NoReply';
  }
}

/** A handshake that failed fails the same on every try, and no request reached the server. */
export class HandshakeFailed extends Error {
  constructor(message: string, cause: Error) {
    super(message, { cause });
    this.name = 'HandshakeFailed';
  }
}

/** What the client shows a server that asks who it is, both as PEM. */
export interface ClientCertificate {
  readonly cert: string;
  readonly key: string;
}

/** The CAs an https request trusts, asked for at its first request. */
export type Roots = () => string[];

/** What an https request trusts, and shows a server that asks who the client is. */
export interface Tls {
  readonly ca: Roots;
  /** What a refusal of a certificate whose CA is not trusted adds, as where to name the CA. */
  readonly untrusted: string;
  readonly client?: ClientCertificate;
}

/** Node trusts only its own CA list unless told; the system store holds the CAs a company adds. `default` keeps NODE_EXTRA_CA_CERTS. */
export function trusted(): Roots {
  let list: string[] | undefined;
  return () => (list ??= [...getCACertificates('default'), ...getCACertificates('system')]);
}

/** What a certificate whose CA is not trusted is refused with. */
const UNKNOWN_ISSUER = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

/** An alert the server sent, as for a client certificate it asks for and is not shown; another ERR_SSL_ code is a connection that broke. */
const ALERT = /^ERR_SSL_\w*_ALERT_/;

const hintFor = (code: string | undefined, untrusted: string) => (code !== undefined && UNKNOWN_ISSUER.has(code) ? untrusted : '');

/** A certificate not trusted marks the socket; EPROTO is a server that speaks no TLS, or none Clay takes. */
function handshakeFailed(request: ClientRequest, error: Error, what: string, untrusted: string): HandshakeFailed | undefined {
  const { socket } = request;
  if (!(socket instanceof TLSSocket)) return undefined;

  const { code } = error as NodeJS.ErrnoException;
  if (socket.authorizationError === null && code !== 'EPROTO' && !(code !== undefined && ALERT.test(code))) return undefined;

  return new HandshakeFailed(`${what} failed the TLS handshake (${code ?? error.message})${hintFor(code, untrusted)}`, error);
}

/** What the request or the response emits is the connection failing, or the timeout ending it. */
function noReply(error: unknown, what: string, signal: AbortSignal, timeout: number): NoReply {
  if (signal.aborted) return new NoReply(`${what} (timed out after ${timeout}s)`, error);
  if (!(error instanceof Error)) throw error;

  const { code, message } = error as NodeJS.ErrnoException;
  return new NoReply(`${what} (${code ?? message})`, error);
}

/**
 * The client is named, as a proxy may refuse a request that names none.
 * A wrong header throws here, outside the promise: that is a mistake in Clay, not the server giving no answer.
 */
function sent(url: URL, { method, body, headers, query = {} }: Outgoing, signal: AbortSignal, { ca, untrusted, client }: Tls): Promise<IncomingMessage> {
  const length = body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body, 'utf8')) };
  const options = { method, headers: { 'User-Agent': 'clay', ...headers, ...length }, signal };
  const target = withQuery(url, query);
  const request: ClientRequest = url.protocol === 'https:' ? tlsRequest(target, { ...options, ca: ca(), ...client }) : plainRequest(target, options);

  const answered = new Promise<IncomingMessage>((resolve, reject) => {
    request.once('response', resolve);
    request.on('error', (error) => reject(handshakeFailed(request, error, `${method} ${url.href}`, untrusted) ?? error));
  });
  request.end(body);

  return answered;
}

/** The decoder drops a byte order mark, and puts U+FFFD for a byte that is no UTF-8. */
async function textOf(response: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);

  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Node keeps a header it may get more than once, as `set-cookie`, as a list. */
const headersOf = ({ headers }: IncomingMessage): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => (value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]])));

/**
 * No redirect is followed: a POST sent on as a GET would be answered 200, which would count as written or locked.
 * The body is read apart, so one cut off after the status is not taken for no answer.
 */
export async function tryOnce(url: URL, request: Outgoing, timeout: number, tls: Tls): Promise<Reply | NoReply> {
  const signal = AbortSignal.timeout(timeout * 1000);
  const answered = sent(url, request, signal, tls);
  let response: IncomingMessage;
  try {
    response = await answered;
  } catch (error) {
    if (error instanceof HandshakeFailed) throw error;

    return noReply(error, `${request.method} ${url.href} got no answer`, signal, timeout);
  }

  // Node leaves statusCode unset only on a message a server receives.
  const { statusCode: status = 0 } = response;
  try {
    return { status, body: await textOf(response), headers: headersOf(response) };
  } catch (error) {
    return noReply(error, `${request.method} ${url.href} answered ${status}, but the body was cut off`, signal, timeout);
  }
}
