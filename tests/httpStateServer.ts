import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { AddressInfo } from 'node:net';
import path from 'node:path';

export interface Received {
  readonly method: string;
  readonly path: string;
  /** The `ID` a write names its lock by. */
  readonly id: string | null;
  readonly body: string;
  /** Whether `Content-MD5` matched the body. */
  readonly digestMatches: boolean;
  readonly authorization: string | undefined;
  /** `Content-Length`, which a server may need to take a body at all. */
  readonly length: string | undefined;
  readonly userAgent: string | undefined;
}

interface Answer {
  status: number;
  /** Bytes where a test needs some that are not UTF-8. */
  body?: string | Buffer;
  location?: string;
  retryAfter?: string;
  cut?: boolean;
  stall?: boolean;
}

/** An answer of its own for the next request a test names, as a failing server gives: `hang` never answers, `lost` acts and answers nothing, `until` acts once it resolves. */
type Override = Answer | { hang: true } | { lost: true } | { until: Promise<void> };

const read = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

/** A cut body promises more than it sends, then the connection closes; a stalled one stops sending and stays open. */
function send(response: ServerResponse, { status, body = '', location, retryAfter, cut, stall }: Answer): void {
  response.writeHead(status, { ...(location && { location }), ...(retryAfter && { 'retry-after': retryAfter }), ...((cut || stall) && { 'content-length': '100' }) });
  if (cut) response.write('{', () => response.destroy());
  else if (stall) response.write('{');
  else response.end(body);
}

const digestOf = (body: string) => createHash('md5').update(body, 'utf8').digest('base64');

const certificate = (file: string) => readFileSync(path.join(__dirname, 'tls', file));

interface TlsOptions {
  readonly askClient?: boolean;
  /** Fixtures in tests/tls, the first of which the key is for. */
  readonly shows?: string;
}

/** A state server as Terraform's http backend expects one: the state at /state, its lock at /lock. A second state at /other shares the lock. */
export class HttpStateServer {
  state: string | undefined;
  other: string | undefined;
  lock: string | undefined;
  /** The `Authorization` every request must carry, where the server asks for one. */
  authorization: string | undefined;
  readonly received: Received[] = [];
  private overrides = new Map<string, Override[]>();
  private server: Server;

  private constructor(
    private readonly tls: boolean,
    { askClient = false, shows = 'server' }: TlsOptions
  ) {
    const listener = this.answer.bind(this);
    const asks = askClient && { requestCert: true, rejectUnauthorized: true, ca: certificate('ca.pem') };
    const names = shows.split('+');
    const options = { key: certificate(`${names[0]}.key`), cert: Buffer.concat(names.map((name) => certificate(`${name}.pem`))), ...asks };
    this.server = tls ? createTlsServer(options, listener) : createServer(listener);
  }

  /**
   * Over TLS, the server shows the certificate the test CA signed for localhost and 127.0.0.1, or the chain `shows` names, as `chained+intermediate`.
   * `askClient` refuses a client the test CA did not sign.
   */
  static async start({ tls = false, ...options }: { tls?: boolean } & TlsOptions = {}): Promise<HttpStateServer> {
    const server = new HttpStateServer(tls, options);
    server.server.listen(0, '127.0.0.1');
    await once(server.server, 'listening');
    return server;
  }

  get url(): string {
    return `${this.tls ? 'https' : 'http'}://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** `request` is a method and a path, as `GET /state`; each answer is given once, in turn. */
  override(request: string, ...answers: Override[]): void {
    this.overrides.set(request, [...(this.overrides.get(request) ?? []), ...answers]);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    this.server.close();
    await once(this.server, 'close');
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url!, this.url);
    const body = await read(request);
    const method = request.method!;
    const digest = request.headers['content-md5'];
    const { authorization, 'content-length': length, 'user-agent': userAgent } = request.headers;
    this.received.push({ method, path: url.pathname, id: url.searchParams.get('ID'), body, digestMatches: digest === digestOf(body), authorization, length, userAgent });

    const key = `${method} ${url.pathname}`;
    const override: Override | { asUsual: true } = this.overrides.get(key)?.shift() ?? { asUsual: true };
    if ('hang' in override) return;
    if ('until' in override) await override.until;

    const answer = 'status' in override ? override : this.served(key, body, authorization);
    if ('lost' in override) response.destroy();
    else send(response, answer);
  }

  private served(key: string, body: string, authorization: string | undefined): Answer {
    const refused = this.authorization !== undefined && authorization !== this.authorization;
    return refused ? { status: 401 } : this.serve(key, body);
  }

  private serve(key: string, body: string): Answer {
    if (key === 'GET /state') return this.state === undefined ? { status: 404 } : { status: 200, body: this.state };
    if (key === 'POST /state') {
      this.state = body;
      return { status: 200 };
    }
    if (key === 'GET /other') return this.other === undefined ? { status: 404 } : { status: 200, body: this.other };
    if (key === 'POST /other') {
      this.other = body;
      return { status: 200 };
    }
    if (key === 'LOCK /lock') return this.take(body);
    if (key === 'UNLOCK /lock') return this.release(body);

    return { status: 405 };
  }

  private take(body: string): Answer {
    if (this.lock !== undefined) return { status: 423, body: this.lock };

    this.lock = body;
    return { status: 200 };
  }

  private release(body: string): Answer {
    if (this.lock !== body) return { status: 409, body: this.lock ?? '' };

    this.lock = undefined;
    return { status: 200 };
  }
}
