import { jsonText, NAME } from '@clay/core';
import { inspect } from 'node:util';

// C0 but tab and line feed, DEL, C1, and the direction marks and controls that make a line show other than it is.
// eslint-disable-next-line no-control-regex -- matching control characters is what this is for.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** Each control character shows as one of its own, one cell wide, so text from outside Clay cannot drive the terminal. */
export function printable(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll(CONTROL, (control) => {
    const code = control.codePointAt(0)!;
    if (code < 0x20) return String.fromCodePoint(0x24_00 + code);
    return code === 0x7f ? '\u2421' : '\uFFFD';
  });
}

/** Reading what code from outside Clay threw may run more of that code, so it may throw anything again. */
function readable(read: () => unknown): string {
  try {
    const text = read();
    return typeof text === 'string' ? text : inspect(text);
  } catch {
    return 'an error that cannot be read';
  }
}

function reason(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  return typeof error.message === 'string' && error.message !== '' ? error.message : error.name;
}

/** What was thrown says; anything may be thrown by code from outside Clay. */
export const reasonOf = (error: unknown): string => readable(() => reason(error));

/** The same with where it was thrown, where that is known. */
export const stackOf = (error: unknown): string => readable(() => (error instanceof Error && typeof error.stack === 'string' ? error.stack : reason(error)));

/** What an error says, printable. */
export function messageOf(error: unknown): string {
  return printable(reasonOf(error));
}

/** A name as a configuration writes it, quoted when it is not one a configuration can write bare. */
export function attributeName(name: string): string {
  return NAME.test(name) ? name : jsonText(name);
}
