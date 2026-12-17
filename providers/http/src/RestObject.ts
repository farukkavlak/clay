import type { Retry, Tls } from '@clay/http';
import { isRecord, MAX_NESTING, nestingOf } from '@clay/provider';
import type { CreateRequest, PlannedChange, PlanRequest, ProviderKit, Refusal, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';

import { Answer, Client, isSuccess, isUnanswered, jsonTextIn, textIn, triedOf } from './Client';

/** The API, from the provider's configuration; asked only when a request is sent. */
export interface Api {
  readonly base: () => URL;
  readonly retry: () => Retry;
  readonly tls: () => Tls;
  /** The settings of the provider's block a request may send, by name. */
  readonly sent: () => string[];
  /** What a 401 comes of, and the settings to change; it quotes no value. */
  readonly unauthorized: () => string;
  /** Sent with every request; Node sends a header once whatever its case, the last given, so one of its headers takes a default's place. */
  readonly credentials: () => Promise<{ readonly headers: Record<string, string>; readonly query: Record<string, string> }>;
}

const SENT = { accept: 'application/json', 'content-type': 'application/json' };

const ASKED = { accept: 'application/json' };

/** An object already gone is what a delete wants. */
const GONE = new Set([404, 410]);

/** What an answer says, cut short; an API gives its reason for a refusal in the body. */
const REASON_LENGTH = 200;

/** Both send the whole of `data`, so a repeat leaves the same object. */
const UPDATE_METHODS = new Set(['PUT', 'PATCH']);

const DEFAULT_UPDATE_METHOD = 'PUT';

const DEFAULT_ID_KEY = ['id'];

/** An address drops `.` and `..`, which would lead out of the API's path. */
const DOTS = new Set(['.', '..']);

const isPlainSegment = (segment: string) => segment !== '' && !DOTS.has(segment) && !/[?#]/.test(segment);

function checkPath({ Refusal }: ProviderKit, path: string): void {
  if (
    !path.startsWith('/') ||
    !path
      .slice(1)
      .split('/')
      .every((segment) => isPlainSegment(segment))
  )
    throw new Refusal(
      `rest_object "path" is ${JSON.stringify(path)}; it takes a path such as "/things", which starts with "/" and has no empty, "." or ".." part and no "?" or "#"`,
      {
        quotes: ['path'],
      }
    );
}

/** An id names one object below the path. */
function checkId({ Refusal }: ProviderKit, id: unknown): void {
  if (typeof id === 'string' && (id === '' || DOTS.has(id)))
    throw new Refusal(`rest_object "id" is ${JSON.stringify(id)}; it takes a string other than "", "." and ".."`, { quotes: ['id'] });
}

function checkIdKey({ Refusal }: ProviderKit, keys: unknown[]): void {
  if (keys.length === 0) throw new Refusal('rest_object "id_key" is an empty list; it takes the keys that lead to the id in what a POST answers, as ["data", "id"]');
  // A null key would be read as the key "null".
  if (keys.includes(null)) throw new Refusal('rest_object "id_key" holds null; each step to the id is a key');
}

/** What a message quotes that names a request by its method and address. */
const ADDRESS = { quotes: ['path', 'id', 'update_method', 'id_key'], quotesConfig: ['url'] };

/**
 * The keys `data` set, with what the server holds for each, so a change made outside Clay shows. A key the server adds is left out. A key
 * it does not give back (a password) or gives as null keeps what was set. An array of another length is the server's whole.
 */
function heldFor(set: unknown, held: unknown): unknown {
  if (Array.isArray(set) && Array.isArray(held) && set.length === held.length) return set.map((item, index) => heldFor(item, held[index]));
  if (!isRecord(set) || !isRecord(held)) return held;

  return Object.fromEntries(Object.entries(set).map(([key, value]) => [key, Object.hasOwn(held, key) && held[key] !== null ? heldFor(value, held[key]) : value]));
}

/** A value not known until apply, as null: the server's value takes its place where it gives one. */
function known(value: unknown, isUnknown: (value: unknown) => boolean): unknown {
  if (isUnknown(value)) return null;
  if (Array.isArray(value)) return value.map((item) => known(item, isUnknown));

  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, known(item, isUnknown)])) : value;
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
    private readonly api: Api
  ) {}

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      path: { type: types.string, required: true, forceNew: true },
      data: { type: types.dynamic, required: true },
      update_method: { type: types.string, default: DEFAULT_UPDATE_METHOD },
      id_key: { type: types.list(types.string), default: DEFAULT_ID_KEY },
      // Given, the object is put at it; left out, the server gives it.
      id: { type: types.string, optional: true, computed: true, kept: true, forceNew: true },
      // An API often gives back what it was sent.
      response: { type: types.dynamic, computed: true, sensitiveWith: ['data'] },
    };
  }

  async validate({ path, data, update_method: method, id_key: idKey, id }: Record<string, unknown>): Promise<void> {
    const { kit } = this;
    if (typeof path === 'string') checkPath(kit, path);
    checkId(kit, id);
    if (Array.isArray(idKey)) checkIdKey(kit, idKey);
    if (typeof method === 'string' && !UPDATE_METHODS.has(method))
      throw new kit.Refusal(`rest_object "update_method" is ${JSON.stringify(method)}; it takes PUT or PATCH`, { quotes: ['update_method'] });
    if (data === null || kit.isUnknown(data) || isRecord(data)) return;

    const kind = data instanceof kit.ExactNumber ? 'a number' : kindOf(data);
    throw new kit.Refusal(`rest_object "data" is ${kind}; it takes an object, sent as JSON`);
  }

  async plan(request: PlanRequest): Promise<PlannedChange> {
    return this.kit.planFromSchema(await this.getSchema(), request);
  }

  async read(prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const response = await this.fetch(this.itemAt(prior.path as string, prior.id as string));

    return response && { ...prior, data: heldFor(prior.data, response), response };
  }

  /** The id is the one the server gave the object; the block's path says which collection holds it. */
  async importResource(id: string, { path, data, update_method: method, id_key: idKey, id: given }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (typeof path !== 'string') throw new this.kit.Refusal('rest_object "path" is not known until apply, so Clay cannot find the object to import yet');
    if (DOTS.has(id)) throw new this.kit.Refusal(`rest_object cannot import the id ${JSON.stringify(id)}, which names no single object in ${path}`, { quotes: ['path'] });
    if (typeof given === 'string' && given !== id)
      throw new this.kit.Refusal(
        `rest_object cannot import the id ${JSON.stringify(id)}, as its block gives the id ${JSON.stringify(given)}; the next plan would delete the object and make another`,
        { quotes: ['id'] }
      );

    return {
      path,
      id,
      data: known(data, this.kit.isUnknown),
      update_method: typeof method === 'string' ? method : DEFAULT_UPDATE_METHOD,
      id_key: Array.isArray(idKey) ? idKey : DEFAULT_ID_KEY,
    };
  }

  async create({ planned, made }: CreateRequest): Promise<Record<string, unknown>> {
    if (typeof planned.id === 'string') return await this.putAt(planned.id, planned, made);

    const collection = this.collectionAt(planned.path as string);
    const answer = await this.send('POST', collection, SENT, JSON.stringify(planned.data));
    if (!isSuccess(answer.status)) throw this.refused('POST', collection, answer);

    const id = this.idIn(this.objectIn('POST', collection, answer), planned.id_key as string[], collection);
    made({ ...planned, id });
    const item = this.itemAt(planned.path as string, id);

    return { ...planned, id, response: await this.readAfter(item, `POST ${collection.href} made ${item.href}`) };
  }

  /** The client picks the id, and a PUT makes the object at its address. */
  private async putAt(id: string, planned: Record<string, unknown>, made: CreateRequest['made']): Promise<Record<string, unknown>> {
    const item = this.itemAt(planned.path as string, id);
    const answer = await this.send('PUT', item, SENT, JSON.stringify(planned.data));
    if (!isSuccess(answer.status)) throw this.refused('PUT', item, answer);

    made(planned);
    return { ...planned, response: await this.readAfter(item, `PUT ${item.href} made it`) };
  }

  // A new path replaces the object, so only its data changes here.
  async update({ prior, planned }: UpdateRequest): Promise<Record<string, unknown>> {
    const item = this.itemAt(prior.path as string, prior.id as string);
    const method = planned.update_method as string;
    const answer = await this.send(method, item, SENT, JSON.stringify(planned.data));
    if (!isSuccess(answer.status)) throw this.refused(method, item, answer);

    return { ...planned, response: await this.readAfter(item, `${method} ${item.href} changed it`) };
  }

  async delete(prior: Record<string, unknown>): Promise<void> {
    const item = this.itemAt(prior.path as string, prior.id as string);
    const reply = await this.send('DELETE', item, ASKED);
    if (!isSuccess(reply.status) && !GONE.has(reply.status)) throw this.refused('DELETE', item, reply);
  }

  /** The object a write left, which must be there. */
  private async readAfter(item: URL, written: string): Promise<Record<string, unknown>> {
    const response = await this.fetch(item);
    if (response === null) throw this.failed(`${written}, but GET answered 404 for it`);

    return response;
  }

  /** The object as the server holds it, or `null` where it answers 404. */
  private async fetch(item: URL): Promise<Record<string, unknown> | null> {
    const reply = await this.send('GET', item, ASKED);
    if (reply.status === 404) return null;
    if (!isSuccess(reply.status)) throw this.refused('GET', item, reply);

    return this.objectIn('GET', item, reply);
  }

  /** A POST that got no answer may have made the object, and another would make a second; a 429 says it was not taken. */
  private async send(method: string, url: URL, headers: Record<string, string>, body?: string): Promise<Answer> {
    const own = await this.api.credentials();
    const request = { method, headers: { ...headers, ...own.headers }, body, query: own.query };
    const tries = { retry: this.api.retry(), repeatable: method !== 'POST', tls: this.api.tls() };
    try {
      return await this.client.send(url, request, tries);
    } catch (error) {
      if (isUnanswered(error)) throw this.failed(error.message, error);
      throw error;
    }
  }

  private failed(message: string, cause?: Error): Refusal {
    return new this.kit.Refusal(message, { ...ADDRESS, cause });
  }

  /** `text` is the server's, which may hold whatever it was sent, in another form too, so it is left out of the shorter reason. */
  private failedWith(message: string, text: string, { cause, note = '' }: { cause?: Error; note?: string } = {}): Refusal {
    const quotes = { quotes: [...ADDRESS.quotes, 'data'], quotesConfig: this.api.sent() };
    return new this.kit.Refusal(`${message}: ${text}${note}`, { ...quotes, shorter: this.failed(`${message}${note}`), cause });
  }

  private refused(method: string, url: URL, { status, body, tries }: Answer): Refusal {
    const message = `${method} ${url.href} answered ${status}${triedOf(tries)}`;
    const text = textIn(body);
    const note = status === 401 ? `\n${this.api.unauthorized()}` : '';
    if (text.trim() === '') return this.failed(`${message}${note}`);

    return this.failedWith(message, text.length > REASON_LENGTH ? `${text.slice(0, REASON_LENGTH)}…` : text, { note });
  }

  private collectionAt(path: string): URL {
    return new URL(`${this.api.base().href.replace(/\/$/, '')}${path}`);
  }

  private itemAt(path: string, id: string): URL {
    return new URL(`${this.collectionAt(path).href}/${encodeURIComponent(id)}`);
  }

  /** Numbers stay exact, as a configuration's do. */
  private objectIn(method: string, url: URL, answer: Answer): Record<string, unknown> {
    const said = `${method} ${url.href} answered`;
    const body = jsonTextIn(answer.body, (what) => this.failed(`${said} ${what}`));
    let plain: unknown;
    try {
      plain = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) throw this.failedWith(`${said} no JSON`, error.message, { cause: error });
      throw error;
    }
    if (!isRecord(plain)) throw this.failed(`${said} ${kindOf(plain)}, where Clay takes a JSON object`);
    if (nestingOf(plain) > MAX_NESTING) throw this.failed(`${said} JSON nested more than ${MAX_NESTING} levels deep, which Clay cannot hold`);

    return this.exactly(said, body);
  }

  private exactly(said: string, body: string): Record<string, unknown> {
    const { ExactNumber, NumberError } = this.kit;
    try {
      return ExactNumber.readJSON(body) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof NumberError) throw this.failedWith(`${said} a number Clay cannot hold`, error.message, { cause: error });
      throw error;
    }
  }

  private idIn(made: Record<string, unknown>, keys: string[], collection: URL): string {
    const id = keys.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), made);
    if (typeof id === 'string' && id !== '' && !DOTS.has(id)) return id;
    if (id instanceof this.kit.ExactNumber) return id.toString();

    const shown = keys.map((key) => JSON.stringify(key)).join('.');
    throw this.failed(`POST ${collection.href} answered no ${shown} that is a number or a string other than "", "." and "..", so Clay cannot find what it may have made there`);
  }
}
