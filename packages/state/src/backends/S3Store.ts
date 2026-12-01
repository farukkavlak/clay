import type { ListObjectsV2CommandOutput, S3Client, S3ServiceException } from '@aws-sdk/client-s3';

import { NoAnswer } from './httpRequest';
import { StoreBackend } from './StoreBackend';
import { ListedText, Raced, StoredText, TextStore } from './TextStore';

type Sdk = typeof import('@aws-sdk/client-s3');

export interface S3Settings {
  readonly bucket: string;
  readonly key: string;
  readonly region: string;
  /** False where the region came from the environment, which `init` does not record. */
  readonly regionInBlock: boolean;
  /** Unset for AWS itself. */
  readonly endpoint?: URL;
  /** The bucket in the path, not in the host name, as most servers other than AWS want it. */
  readonly pathStyle: boolean;
}

/** How long a request may take, and how often it is sent in all. */
export interface S3Limits {
  readonly timeout: number;
  readonly attempts: number;
}

const LIMITS: S3Limits = { timeout: 30, attempts: 3 };

/** In bytes of UTF-8. */
export const LONGEST_S3_KEY = 1024;

/** What S3 answered, or the error it answered with. */
type Outcome<T> = { readonly output: T; readonly refused?: undefined } | { readonly refused: S3ServiceException };

const statusOf = (refused: S3ServiceException) => refused.$metadata.httpStatusCode;

/** Only a missing key is no state; a missing bucket is an error. */
const isMissing = (refused: S3ServiceException) => refused.name === 'NoSuchKey';

const triedOf = (tries: number | undefined) => (tries !== undefined && tries > 1 ? ` after ${tries} tries` : '');

/** Why a request got no answer, from the system's error code or the SDK's timeout, and how often the SDK tried it. */
function noAnswerOf(error: unknown, timeout: number): { readonly why: string; readonly tries: number | undefined } | undefined {
  if (!(error instanceof Error)) return undefined;

  const tries = '$metadata' in error ? (error.$metadata as { attempts?: number }).attempts : undefined;
  // The SDK names a reset connection a TimeoutError too, with its code; a connection it gave up on has none.
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ETIMEDOUT' || (code === undefined && error.name === 'TimeoutError')) return { why: `timed out after ${timeout}s`, tries };
  if (typeof code === 'string') return { why: code, tries };

  return undefined;
}

/** Each text is an object of one bucket. */
class S3Store implements TextStore {
  readonly name = 'S3';
  private connection: Promise<{ readonly sdk: Sdk; readonly client: S3Client }> | undefined;

  constructor(
    private readonly settings: S3Settings,
    private readonly limits: S3Limits
  ) {}

  place(key: string): string {
    const { bucket, endpoint } = this.settings;
    return `s3://${bucket}/${key}${endpoint === undefined ? '' : ` at ${endpoint.href}`}`;
  }

  tooLong(key: string): string | undefined {
    const bytes = Buffer.byteLength(key, 'utf8');
    return bytes > LONGEST_S3_KEY ? `a key of ${bytes} bytes, and S3 takes ${LONGEST_S3_KEY} at most` : undefined;
  }

  async get(key: string): Promise<StoredText | undefined> {
    const outcome = await this.send('GetObject', key, async (sdk, client) => {
      const { Body, ETag } = await client.send(new sdk.GetObjectCommand({ Bucket: this.settings.bucket, Key: key }));
      if (ETag === undefined) throw new Error(`GetObject ${this.place(key)} answered with no ETag, which Clay needs to release a lock safely`);

      return { text: (await Body?.transformToString('utf8')) ?? '', version: ETag };
    });
    if (outcome.refused && isMissing(outcome.refused)) return undefined;
    if (outcome.refused) throw this.unexpected('GetObject', key, outcome.refused);

    return outcome.output;
  }

  async put(key: string, text: string): Promise<void> {
    const outcome = await this.sendPut(key, text, false);
    if (outcome.refused) throw this.unexpected('PutObject', key, outcome.refused);
  }

  /** 409 is another request on the same key at the same time. */
  async putIfAbsent(key: string, text: string): Promise<'written' | 'present' | Raced> {
    const outcome = await this.sendPut(key, text, true);
    if (!outcome.refused) return 'written';

    const status = statusOf(outcome.refused);
    if (status === 412) return 'present';

    const error = this.unexpected('PutObject', key, outcome.refused);
    if (status !== 409) throw error;

    return { raced: error };
  }

  async delete(key: string): Promise<void> {
    const outcome = await this.sendDelete(key);
    if (outcome.refused && !isMissing(outcome.refused)) throw this.unexpected('DeleteObject', key, outcome.refused);
  }

  /** Servers answer a delete the object changed under with 404, 409 or 412 alike. */
  async deleteVersion(key: string, version: string): Promise<'deleted' | Raced> {
    const outcome = await this.sendDelete(key, version);
    if (!outcome.refused) return 'deleted';

    const status = statusOf(outcome.refused);
    const error = this.unexpected('DeleteObject', key, outcome.refused);
    if (!isMissing(outcome.refused) && status !== 409 && status !== 412) throw error;

    return { raced: error };
  }

  async *list(prefix: string): AsyncGenerator<readonly ListedText[]> {
    let token: string | undefined;
    do {
      const page = await this.listed(prefix, token);
      yield (page.Contents ?? []).flatMap(({ Key, Size }) => (Key === undefined ? [] : [{ key: Key, size: Size }]));
      token = this.nextToken(prefix, page);
    } while (token !== undefined);
  }

  private async listed(prefix: string, token: string | undefined): Promise<ListObjectsV2CommandOutput> {
    const outcome = await this.send('ListObjectsV2', prefix, (sdk, client) =>
      client.send(new sdk.ListObjectsV2Command({ Bucket: this.settings.bucket, Prefix: prefix, ContinuationToken: token }))
    );
    if (!outcome.refused) return outcome.output;
    if (outcome.refused.name === 'AccessDenied')
      throw new Error(`S3 refused to list ${this.place(prefix)}; finding workspaces needs s3:ListBucket on bucket "${this.settings.bucket}"`, { cause: outcome.refused });

    throw this.unexpected('ListObjectsV2', prefix, outcome.refused);
  }

  /** A list cut short would hide workspaces, and `init` would leave them behind. */
  private nextToken(prefix: string, { IsTruncated, NextContinuationToken }: ListObjectsV2CommandOutput): string | undefined {
    if (!IsTruncated) return undefined;
    if (NextContinuationToken === undefined) throw new Error(`The listing of ${this.place(prefix)} was cut short with no way to go on`);

    return NextContinuationToken;
  }

  private sendPut(key: string, text: string, onlyIfAbsent: boolean): Promise<Outcome<unknown>> {
    return this.send('PutObject', key, (sdk, client) =>
      client.send(new sdk.PutObjectCommand({ Bucket: this.settings.bucket, Key: key, Body: text, ContentType: 'application/json', ...(onlyIfAbsent && { IfNoneMatch: '*' }) }))
    );
  }

  private sendDelete(key: string, version?: string): Promise<Outcome<unknown>> {
    return this.send('DeleteObject', key, (sdk, client) => client.send(new sdk.DeleteObjectCommand({ Bucket: this.settings.bucket, Key: key, IfMatch: version })));
  }

  /** An error S3 answered is handed back; one where it gave no answer, or no credentials were found, is thrown. */
  private async send<T>(operation: string, key: string, request: (sdk: Sdk, client: S3Client) => Promise<T>): Promise<Outcome<T>> {
    const { sdk, client } = await this.connected();
    try {
      return { output: await request(sdk, client) };
    } catch (error) {
      if (error instanceof sdk.S3ServiceException) return { refused: error };

      if (error instanceof Error && error.name === 'CredentialsProviderError')
        throw new Error(`${operation} ${this.place(key)} found no AWS credentials; give them in AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, a profile or a role`, {
          cause: error,
        });

      const failure = noAnswerOf(error, this.limits.timeout);
      if (failure !== undefined) throw new NoAnswer(`${operation} ${this.place(key)} got no answer (${failure.why})${triedOf(failure.tries)}`, error);

      throw error;
    }
  }

  /** The SDK is loaded by the first request, so a run with no S3 backend never loads it. */
  private connected(): Promise<{ readonly sdk: Sdk; readonly client: S3Client }> {
    this.connection ??= import('@aws-sdk/client-s3').then((sdk) => {
      const { region, endpoint, pathStyle } = this.settings;
      const { timeout, attempts } = this.limits;
      const client = new sdk.S3Client({
        region,
        endpoint: endpoint?.href,
        forcePathStyle: pathStyle,
        maxAttempts: attempts,
        requestHandler: { connectionTimeout: timeout * 1000, requestTimeout: timeout * 1000, throwOnRequestTimeout: true },
      });
      return { sdk, client };
    });

    return this.connection;
  }

  private unexpected(operation: string, key: string, refused: S3ServiceException): Error {
    const { name, message, $metadata } = refused;
    return new Error(`${operation} ${this.place(key)} answered ${$metadata.httpStatusCode ?? 'with no status'} ${name}${triedOf($metadata.attempts)}: ${message}`, {
      cause: refused,
    });
  }
}

export function s3Backend(settings: S3Settings, limits: S3Limits = LIMITS): StoreBackend {
  const { bucket, key, region, regionInBlock, endpoint, pathStyle } = settings;
  const store = new S3Store(settings, limits);

  return new StoreBackend(store, key, {
    type: 's3',
    where: store.place(key),
    settings: { bucket, key, ...(regionInBlock && { region }), ...(endpoint && { endpoint: endpoint.href }), use_path_style: pathStyle },
  });
}
