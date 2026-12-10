import type { Refuse } from './certificates';
import { RETRY_LIMITS } from './retry';

/**
 * An address a request may go to. Node would send credentials in it as basic auth, and every message that names the address would print
 * them. `refuse` takes the problem, which follows the setting's name.
 */
export function checkedUrl(text: string, refuse: Refuse): URL {
  if (!URL.canParse(text)) refuse(`is ${JSON.stringify(text)}, which is not a URL`);

  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse(`is ${JSON.stringify(text)}; it takes an http or https address`);
  if (url.username !== '' || url.password !== '') refuse('holds credentials, which would be printed wherever the address is');

  return url;
}

/** How a message names the two settings of basic auth. */
export interface BasicNames {
  readonly username: string;
  readonly password: string;
}

/** The Authorization header of basic auth, or undefined with no username. Basic auth cannot send a colon in a username, and sends a password only with one. */
export function basicAuthorization(username: string | undefined, password: string | undefined, named: BasicNames, refuse: Refuse): string | undefined {
  if (username === undefined) {
    if (password !== undefined) refuse(`${named.password} is set and ${named.username} is not; basic auth sends a password only with a username`);

    return undefined;
  }
  if (username.includes(':')) refuse(`${named.username} holds a colon, which basic auth cannot send in a username`);

  return `Basic ${Buffer.from(`${username}:${password ?? ''}`, 'utf8').toString('base64')}`;
}

/** A retry setting as written, a whole number in its range; an exact number is read by its text, so none is rounded. */
export function retryValue(name: string, written: { toString(): string }, refuse: Refuse): number {
  const { least, most, unit } = RETRY_LIMITS[name];
  const text = written.toString();
  const value = Number(text);
  if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value)) refuse(`is ${text}, which is not a whole number`);
  if (value < least || value > most) refuse(`is ${value}; it takes ${least} to ${most} ${unit}`);

  return value;
}

/** `refuse` names retry_wait_min. */
export function checkWaits(waitMin: number, waitMax: number, refuse: Refuse): void {
  if (waitMin > waitMax) refuse(`is ${waitMin}, longer than retry_wait_max, ${waitMax}`);
}
