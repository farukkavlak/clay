// The SDK is loaded with import(), which takes its ESM build; its types have to come from the same build.
import type { ContainerClient, ContainerListBlobFlatSegmentResponse, RestError } from '@azure/storage-blob' with { 'resolution-mode': 'import' };
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';

import { NoAnswer } from './httpRequest';
import { passing } from './httpRetry';
import { StoreBackend } from './StoreBackend';
import { ListedText, Raced, StoredText, TextStore } from './TextStore';

type Sdk = typeof import('@azure/storage-blob', { with: { 'resolution-mode': 'import' } });

export const ACCOUNT_KEY = 'AZURE_STORAGE_KEY';
export const SAS_TOKEN = 'AZURE_STORAGE_SAS_TOKEN';

/** A shared key signs each request, a SAS token is sent with each, and Entra ID gives a token for the identity the machine is signed in as. */
export type AzureCredential = { readonly accountKey: string } | { readonly sasToken: string } | { readonly entraId: true };

export interface AzureSettings {
  readonly account: string;
  readonly container: string;
  readonly key: string;
  /** Unset for Azure itself. */
  readonly endpoint?: URL;
  readonly credential: AzureCredential;
}

/** How long a try may take and how often a request is sent in all, and the wait before the second try, doubled after each. */
export interface AzureLimits {
  readonly timeout: number;
  readonly attempts: number;
  readonly wait: number;
}

const LIMITS: AzureLimits = { timeout: 30, attempts: 3, wait: 1 };

export const LONGEST_BLOB_NAME = 1024;

/** What Azure answered, or the error it answered with and after how many tries. */
type Outcome<T> = { readonly output: T; readonly refused?: undefined } | { readonly refused: RestError; readonly tried: number };

type Refused = Extract<Outcome<unknown>, { readonly tried: number }>;

/** One try: an answer, or why none came. */
type Attempt<T> = Outcome<T> | { readonly lost: string; readonly cause: unknown };

type Request<T> = (container: ContainerClient, abortSignal: AbortSignal) => Promise<T>;

interface Connection {
  readonly sdk: Sdk;
  readonly container: ContainerClient;
}

/** Azure answers a write where a blob is with 409, and a server that keeps to the header alone with 412. */
const isTaken = (refused: RestError) => refused.code === 'BlobAlreadyExists' || refused.code === 'ConditionNotMet';

/** The errors Entra ID signs in with, which come before any request is sent. */
const SIGN_IN = new Set(['AggregateAuthenticationError', 'AuthenticationError', 'CredentialUnavailableError']);

const isSignIn = (error: unknown): error is Error => error instanceof Error && SIGN_IN.has(error.name);

/** Only a missing blob is no state; a missing container is an error. */
const isMissing = (refused: RestError) => refused.code === 'BlobNotFound';

const triedOf = (tried: number) => (tried > 1 ? ` after ${tried} tries` : '');

/** Azure's own address, or the endpoint's, with no "/" at the end. */
const baseOf = ({ account, endpoint }: AzureSettings) => (endpoint === undefined ? `https://${account}.blob.core.windows.net` : endpoint.href.replace(/\/$/, ''));

/** The SDK sends a request once, as each try is timed here. Entra ID is loaded only where it signs in. */
async function containerOf(sdk: Sdk, settings: AzureSettings): Promise<ContainerClient> {
  const { credential } = settings;
  const url = `${baseOf(settings)}/${settings.container}`;
  const options = { retryOptions: { maxTries: 1 } };
  if ('accountKey' in credential) return new sdk.ContainerClient(url, new sdk.StorageSharedKeyCredential(settings.account, credential.accountKey), options);
  if ('sasToken' in credential) return new sdk.ContainerClient(`${url}?${credential.sasToken}`, new sdk.AnonymousCredential(), options);

  const { DefaultAzureCredential } = await import('@azure/identity');
  return new sdk.ContainerClient(url, new DefaultAzureCredential(), options);
}

/** Each text is a blob of one container. */
class AzureStore implements TextStore {
  readonly name = 'Azure';
  private connection: Promise<Connection> | undefined;

  constructor(
    private readonly settings: AzureSettings,
    private readonly limits: AzureLimits
  ) {}

  place(key: string): string {
    return `${baseOf(this.settings)}/${this.settings.container}/${key}`;
  }

  tooLong(key: string): string | undefined {
    return key.length > LONGEST_BLOB_NAME ? `a name of ${key.length} characters, and Azure takes ${LONGEST_BLOB_NAME} at most` : undefined;
  }

  async get(key: string): Promise<StoredText | undefined> {
    const outcome = await this.send('GetBlob', key, async (container, abortSignal) => {
      const answer = await container.getBlockBlobClient(key).download(0, undefined, { abortSignal });
      // The SDK refuses an answer without an ETag.
      return { text: answer.readableStreamBody === undefined ? '' : await text(answer.readableStreamBody), version: answer.etag! };
    });
    if (outcome.refused && isMissing(outcome.refused)) return undefined;
    if (outcome.refused) throw this.unexpected('GetBlob', key, outcome);

    return outcome.output;
  }

  async put(key: string, body: string): Promise<void> {
    const outcome = await this.sendPut(key, body, false);
    if (outcome.refused) throw this.unexpected('PutBlob', key, outcome);
  }

  async putIfAbsent(key: string, body: string): Promise<'written' | 'present'> {
    const outcome = await this.sendPut(key, body, true);
    if (!outcome.refused) return 'written';
    if (!isTaken(outcome.refused)) throw this.unexpected('PutBlob', key, outcome);

    return 'present';
  }

  async delete(key: string): Promise<void> {
    const outcome = await this.sendDelete(key);
    if (outcome.refused && !isMissing(outcome.refused)) throw this.unexpected('DeleteBlob', key, outcome);
  }

  /** A delete the blob changed under is answered 404 or 412. */
  async deleteVersion(key: string, version: string): Promise<'deleted' | Raced> {
    const outcome = await this.sendDelete(key, version);
    if (!outcome.refused) return 'deleted';

    const error = this.unexpected('DeleteBlob', key, outcome);
    if (!isMissing(outcome.refused) && outcome.refused.code !== 'ConditionNotMet') throw error;

    return { raced: error };
  }

  async *list(prefix: string): AsyncGenerator<readonly ListedText[]> {
    let marker: string | undefined;
    do {
      const page = await this.listed(prefix, marker);
      yield page.segment.blobItems.map(({ name, properties }) => ({ key: name, size: properties.contentLength }));
      marker = page.continuationToken === '' ? undefined : page.continuationToken;
    } while (marker !== undefined);
  }

  private async listed(prefix: string, marker: string | undefined): Promise<ContainerListBlobFlatSegmentResponse> {
    const outcome = await this.send('ListBlobs', prefix, async (container, abortSignal) => {
      const pages = container.listBlobsFlat({ prefix, abortSignal }).byPage({ continuationToken: marker });
      const { value } = await pages.next();
      return value as ContainerListBlobFlatSegmentResponse;
    });
    if (!outcome.refused) return outcome.output;
    if (outcome.refused.code === 'AuthorizationPermissionMismatch')
      throw new Error(
        `Azure refused to list ${this.place(prefix)}; finding workspaces needs permission to list the blobs of container "${this.settings.container}": "l" in a SAS token, or a data role such as Storage Blob Data Reader`,
        { cause: outcome.refused }
      );

    throw this.unexpected('ListBlobs', prefix, outcome);
  }

  private sendPut(key: string, body: string, onlyIfAbsent: boolean): Promise<Outcome<unknown>> {
    return this.send('PutBlob', key, (container, abortSignal) =>
      container.getBlockBlobClient(key).upload(body, Buffer.byteLength(body, 'utf8'), {
        abortSignal,
        blobHTTPHeaders: { blobContentType: 'application/json' },
        ...(onlyIfAbsent && { conditions: { ifNoneMatch: '*' } }),
      })
    );
  }

  private sendDelete(key: string, version?: string): Promise<Outcome<unknown>> {
    return this.send('DeleteBlob', key, (container, abortSignal) => container.getBlockBlobClient(key).delete({ abortSignal, conditions: { ifMatch: version } }));
  }

  /** No answer, a 429 or a 5xx is tried again; an error Azure answered at the last try is handed back, and no answer is thrown. */
  private async send<T>(operation: string, key: string, request: Request<T>): Promise<Outcome<T>> {
    const connection = await this.connected();
    const asked = `${operation} ${this.place(key)}`;
    for (let tried = 1; ; tried += 1) {
      const attempt = await this.attempt(connection, request, tried, asked);
      const passes = 'lost' in attempt || (attempt.refused !== undefined && passing(attempt.refused.statusCode ?? 0));
      if (!passes || tried === this.limits.attempts) {
        if ('lost' in attempt) throw new NoAnswer(`${asked} got no answer (${attempt.lost})${triedOf(tried)}`, attempt.cause);

        return attempt;
      }

      await sleep(this.limits.wait * 1000 * 2 ** (tried - 1));
    }
  }

  /** The SDK answers a refusal with a status, and a request that got no answer with none. */
  private async attempt<T>({ sdk, container }: Connection, request: Request<T>, tried: number, asked: string): Promise<Attempt<T>> {
    const abortSignal = AbortSignal.timeout(this.limits.timeout * 1000);
    try {
      return { output: await request(container, abortSignal) };
    } catch (error) {
      if (abortSignal.aborted) return { lost: `timed out after ${this.limits.timeout}s`, cause: error };
      if (isSignIn(error))
        throw new Error(`${asked} could not sign in with Entra ID, which is used where neither ${ACCOUNT_KEY} nor ${SAS_TOKEN} is set:\n${error.message}`, {
          cause: error,
        });
      if (!(error instanceof sdk.RestError)) throw error;

      return error.statusCode === undefined ? { lost: error.code ?? error.message, cause: error } : { refused: error, tried };
    }
  }

  /** The SDK is loaded by the first request, so a run with no Azure backend never loads it. */
  private async connected(): Promise<Connection> {
    this.connection ??= import('@azure/storage-blob').then(async (sdk) => ({ sdk, container: await containerOf(sdk, this.settings) }));
    return this.connection;
  }

  /** Azure refuses an identity with no data role as it refuses a SAS token without the permission. */
  private unexpected(operation: string, key: string, { refused, tried }: Refused): Error {
    const message = refused.message.replaceAll('\n', ' ');
    const role =
      'entraId' in this.settings.credential && refused.code === 'AuthorizationPermissionMismatch'
        ? `; the signed-in identity needs a data role on the container, such as Storage Blob Data Contributor`
        : '';
    return new Error(`${operation} ${this.place(key)} answered ${refused.statusCode} ${refused.code ?? 'with no code'}${triedOf(tried)}: ${message}${role}`, { cause: refused });
  }
}

export function azureBackend(settings: AzureSettings, limits: AzureLimits = LIMITS): StoreBackend {
  const { account, container, key, endpoint } = settings;
  const store = new AzureStore(settings, limits);

  return new StoreBackend(store, key, {
    type: 'azure',
    where: store.place(key),
    settings: { storage_account_name: account, container_name: container, key, ...(endpoint && { endpoint: endpoint.href }) },
  });
}
