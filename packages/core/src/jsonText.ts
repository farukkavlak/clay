/**
 * Every character that shows nothing of its own or drives a terminal: controls, format characters such as direction marks, line and
 * paragraph separators, and the letters that are blank, the Hangul fillers and the blank Braille pattern. Tab and line feed lay text out,
 * and JSON text writes them inside a string escaped.
 */
export const UNSEEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]/gu;

/** Each half of a character past U+FFFF apart, as JSON knows no escape longer than four digits. */
function escaped(unseen: string): string {
  let text = '';
  // eslint-disable-next-line unicorn/prefer-code-point -- a code point is the whole character, not one half
  for (let at = 0; at < unseen.length; at++) text += `\\u${unseen.charCodeAt(at).toString(16).padStart(4, '0')}`;

  return text;
}

/** How much of a text is escaped at once: each character escaped takes memory until its piece is done. */
const PIECE = 65_536;

const FIRST_HALF = /[\uD800-\uDBFF]/;

/** The text in pieces that cut no character in two. */
function* piecesOf(text: string): Generator<string> {
  let start = 0;
  while (start < text.length) {
    const last = text[start + PIECE - 1] ?? '';
    const end = start + PIECE + (FIRST_HALF.test(last) ? 1 : 0);
    yield text.slice(start, end);
    start = end;
  }
}

/** A JSON value as JSON text with every unseen character escaped, so it reads back as the same value and looks like no other. */
export function jsonText(value: unknown, indent?: number): string {
  let text = '';
  for (const piece of piecesOf(JSON.stringify(value, undefined, indent))) text += piece.replaceAll(UNSEEN, escaped);

  return text;
}
