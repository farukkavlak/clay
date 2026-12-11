import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { AddressInfo } from 'node:net';
import path from 'node:path';

export interface Asked {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

/**
 * `hang` never answers; `cut` promises a longer body than it sends, then closes. `afterwards` runs once it is given, as a write changes
 * what a server holds.
 */
export interface Answer {
  readonly status?: number;
  readonly headers?: Record<string, string | string[]>;
  /** Bytes where a test needs some that are not UTF-8. */
  readonly body?: string | Buffer;
  readonly hang?: boolean;
  readonly cut?: boolean;
  readonly afterwards?: () => void;
}

const certificate = (file: string) => readFileSync(path.join(__dirname, 'tls', file));

/** Over TLS, the server shows the certificate the test CA signed for 127.0.0.1; `askClient` refuses a client the test CA did not sign. */
export interface Serving {
  readonly tls?: boolean;
  readonly askClient?: boolean;
}

const bodyOf = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

function send(response: ServerResponse, { status = 200, headers = {}, body = '', hang, cut }: Answer): void {
  if (hang) return;

  response.writeHead(status, { ...headers, ...(cut && { 'content-length': '100' }) });
  if (cut) response.write('{', () => response.destroy());
  else response.end(body);
}

/** An HTTP server that gives each path the answer a test sets for the method or for any, 404 where it sets none, and keeps what it was asked. */
export class AnsweringServer {
  readonly asked: Asked[] = [];
  private readonly byPath = new Map<string, Answer>();
  private readonly server: Server;

  private constructor(
    private readonly tls: boolean,
    askClient: boolean
  ) {
    const listener = this.reply.bind(this);
    const asks = askClient && { requestCert: true, rejectUnauthorized: true, ca: certificate('ca.pem') };
    this.server = tls ? createTlsServer({ key: certificate('server.key'), cert: certificate('server.pem'), ...asks }, listener) : createServer(listener);
  }

  static async start({ tls = false, askClient = false }: Serving = {}): Promise<AnsweringServer> {
    const started = new AnsweringServer(tls, askClient);
    started.server.listen(0, '127.0.0.1');
    await once(started.server, 'listening');
    return started;
  }

  get url(): string {
    const { port } = this.server.address() as AddressInfo;
    return `${this.tls ? 'https' : 'http'}://127.0.0.1:${port}`;
  }

  answers(path: string, answer: Answer, method?: string): void {
    this.byPath.set(method === undefined ? path : `${method} ${path}`, answer);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    this.server.close();
    await once(this.server, 'close');
  }

  private async reply(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { method = '', url = '', headers } = request;
    this.asked.push({ method, path: url, headers, body: await bodyOf(request) });
    const answer = this.byPath.get(`${method} ${url}`) ?? this.byPath.get(url) ?? { status: 404, body: 'not found' };
    send(response, answer);
    answer.afterwards?.();
  }
}
