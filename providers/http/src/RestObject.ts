import { NoReply } from '@clay/http';
import type { Reply } from '@clay/http';
import { isRecord, MAX_NESTING, nestingOf } from '@clay/provider';
import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema } from '@clay/provider';

import { Client, isSuccess } from './Client';

const SENT = { accept: 'application/json', 'content-type': 'application/json' };

const ASKED = { accept: 'application/json' };

/** An object already gone is what a delete wants. */
const GONE = new Set([404, 410]);

/** What an answer says, cut short; an API gives its reason for a refusal in the body. */
const REASON_LENGTH = 200;

/** An address drops `.` and `..`, which would lead out of the API's path. */
const DOTS = new Set(['.', '..']);

const isPlainSegment = (segment: string) => segment !== '' && !DOTS.has(segment) && !/[?#]/.test(segment);

function checkPath(path: string): void {
  if (
    !path.startsWith('/') ||
    !path
      .slice(1)
      .split('/')
      .every((segment) => isPlainSegment(segment))
  )
    throw new Error(`rest_object "path" is ${JSON.stringify(path)}; it takes a path such as "/things", which starts with "/" and has no empty, "." or ".." part and no "?" or "#"`);
}

/** An answer Clay cannot use: a status outside 2xx, or a body that is no JSON object. */
class BadAnswer extends Error {
  override name = 'BadAnswer';
}

function refused(method: string, url: URL, { status, body }: Reply): BadAnswer {
  const reason = body.trim() === '' ? '' : `: ${body.length > REASON_LENGTH ? `${body.slice(0, REASON_LENGTH)}…` : body}`;

  return new BadAnswer(`${method} ${url.href} answered ${status}${reason}`);
}

/** What a JSON value is, in a message. */
function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';

  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

/** Each object of a collection sits at `{path}/{id}`, the address its server gave it. */
export class RestObject implements ResourceHandler {
  constructor(
    private readonly kit: ProviderKit,
    private readonly client: Client,
    /** Where the API is, from the provider's configuration; asked only when a request is sent. */
    private readonly base: () => URL
  ) {}

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      path: { type: types.string, required: true, forceNew: true },
      data: { type: types.dynamic, required: true, forceNew: true },
      id: { type: types.string, computed: true },
      response: { type: types.dynamic, computed: true },
    };
  }

  async validate({ path, data }: Record<string, unknown>): Promise<void> {
    if (typeof path === 'string') checkPath(path);
    if (data === null || this.kit.isUnknown(data) || isRecord(data)) return;

    const kind = data instanceof this.kit.ExactNumber ? 'a number' : kindOf(data);
    throw new Error(`rest_object "data" is ${kind}; it takes an object, sent as JSON`);
  }

  async plan(request: PlanRequest): Promise<PlannedChange> {
    return this.kit.planFromSchema(await this.getSchema(), request);
  }

  async read(prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const response = await this.fetch(this.itemAt(prior.path as string, prior.id as string));

    return response && { ...prior, response };
  }

  async create({ planned }: CreateRequest): Promise<Record<string, unknown>> {
    const collection = this.collectionAt(planned.path as string);
    const made = await this.client.send('POST', collection, SENT, JSON.stringify(planned.data));
    if (!isSuccess(made.status)) throw refused('POST', collection, made);

    const id = this.idIn(this.objectIn('POST', collection, made), collection);
    const item = this.itemAt(planned.path as string, id);
    const response = await this.madeAt(item, collection);

    return { ...planned, id, response };
  }

  // Every attribute the configuration sets replaces the object, so no plan updates one.
  async update(): Promise<Record<string, unknown>> {
    throw new Error('rest_object is never updated in place, so an update is a bug in the provider');
  }

  async delete(prior: Record<string, unknown>): Promise<void> {
    const item = this.itemAt(prior.path as string, prior.id as string);
    const reply = await this.client.send('DELETE', item, ASKED);
    if (!isSuccess(reply.status) && !GONE.has(reply.status)) throw refused('DELETE', item, reply);
  }

  /** The state cannot keep an object a create made but could not read, so the message says where it is. */
  private async madeAt(item: URL, collection: URL): Promise<Record<string, unknown>> {
    const lost = (reason: string, cause?: unknown) =>
      new Error(`POST ${collection.href} made ${item.href}, but ${reason}, so Clay does not keep it; delete it by hand before you apply again`, { cause });
    let response: Record<string, unknown> | null;
    try {
      response = await this.fetch(item);
    } catch (error) {
      if (error instanceof BadAnswer || error instanceof NoReply) throw lost(`reading it failed: ${error.message}`, error);
      throw error;
    }
    if (response === null) throw lost('GET answered 404 for it');

    return response;
  }

  /** The object as the server holds it, or `null` where it answers 404. */
  private async fetch(item: URL): Promise<Record<string, unknown> | null> {
    const reply = await this.client.send('GET', item, ASKED);
    if (reply.status === 404) return null;
    if (!isSuccess(reply.status)) throw refused('GET', item, reply);

    return this.objectIn('GET', item, reply);
  }

  private collectionAt(path: string): URL {
    return new URL(`${this.base().href.replace(/\/$/, '')}${path}`);
  }

  private itemAt(path: string, id: string): URL {
    return new URL(`${this.collectionAt(path).href}/${encodeURIComponent(id)}`);
  }

  /** Numbers stay exact, as a configuration's do. */
  private objectIn(method: string, url: URL, { body }: Reply): Record<string, unknown> {
    const said = `${method} ${url.href} answered`;
    let plain: unknown;
    try {
      plain = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) throw new BadAnswer(`${said} no JSON: ${error.message}`, { cause: error });
      throw error;
    }
    if (!isRecord(plain)) throw new BadAnswer(`${said} ${kindOf(plain)}, where Clay takes a JSON object`);
    if (nestingOf(plain) > MAX_NESTING) throw new BadAnswer(`${said} JSON nested more than ${MAX_NESTING} levels deep, which Clay cannot hold`);

    return this.exactly(said, body);
  }

  private exactly(said: string, body: string): Record<string, unknown> {
    const { ExactNumber, NumberError } = this.kit;
    try {
      return ExactNumber.readJSON(body) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof NumberError) throw new BadAnswer(`${said} a number Clay cannot hold: ${error.message}`, { cause: error });
      throw error;
    }
  }

  private idIn(made: Record<string, unknown>, collection: URL): string {
    const { id } = made;
    if (typeof id === 'string' && id !== '' && !DOTS.has(id)) return id;
    if (id instanceof this.kit.ExactNumber) return id.toString();

    throw new Error(`POST ${collection.href} answered no "id" that is a number or a string other than "", "." and "..", so Clay cannot find what it may have made there`);
  }
}
