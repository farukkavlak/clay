/**
 * Every character that shows nothing of its own or drives a terminal: controls, format characters such as direction marks, line and
 * paragraph separators, and the letters that are blank, the Hangul fillers and the blank Braille pattern. Tab and line feed lay text out,
 * and JSON text writes them inside a string escaped.
 */
export const UNSEEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]/gu;

/** A JSON value as JSON text with every unseen character escaped, so it reads back as the same value and looks like no other. */
export function jsonText(value: unknown, indent?: number): string {
  return JSON.stringify(value, undefined, indent).replaceAll(UNSEEN, (unseen) => `\\u${unseen.codePointAt(0)!.toString(16).padStart(4, '0')}`);
}
