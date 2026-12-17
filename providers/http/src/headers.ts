import type { ProviderKit } from '@clay/provider';
import { validateHeaderName, validateHeaderValue } from 'node:http';

/** What Node throws for a header name that is no token, and for a value with a character a header cannot hold. */
const INVALID_HEADER = new Set(['ERR_INVALID_HTTP_TOKEN', 'ERR_INVALID_CHAR']);

const isInvalidHeader = (error: unknown) => error instanceof TypeError && INVALID_HEADER.has((error as NodeJS.ErrnoException).code ?? '');

/**
 * `setting` holds the header, and `named` is how a message names it, as `http "request_headers"`. Only a string value is checked: one not
 * known yet is checked when it is.
 */
export function checkHeader({ Refusal }: ProviderKit, name: string, value: unknown, setting: string, named: string): void {
  try {
    validateHeaderName(name);
    if (typeof value === 'string') validateHeaderValue(name, value);
  } catch (error) {
    if (isInvalidHeader(error)) throw new Refusal(`${named}: ${(error as Error).message}`, { quotes: [setting], cause: error });

    throw error;
  }
}

/** In any case, as a server reads it; one set to null is not sent. */
export const hasAuthorization = (headers: Readonly<Record<string, unknown>>): boolean =>
  Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'authorization' && value !== null);
