import { validateHeaderName, validateHeaderValue } from 'node:http';

/** What Node throws for a header name that is no token, and for a value with a character a header cannot hold. */
const INVALID_HEADER = new Set(['ERR_INVALID_HTTP_TOKEN', 'ERR_INVALID_CHAR']);

const isInvalidHeader = (error: unknown) => error instanceof TypeError && INVALID_HEADER.has((error as NodeJS.ErrnoException).code ?? '');

/** `named` is how a message names the setting, as `http "request_headers"`. Only a string value is checked: one not known yet is checked when it is. */
export function checkHeader(name: string, value: unknown, named: string): void {
  try {
    validateHeaderName(name);
    if (typeof value === 'string') validateHeaderValue(name, value);
  } catch (error) {
    if (isInvalidHeader(error)) throw new Error(`${named}: ${(error as Error).message}`, { cause: error });

    throw error;
  }
}
