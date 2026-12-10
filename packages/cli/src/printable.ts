import { heldReasons, jsonText, readable, reasonOf, spelledAsName, UNSEEN } from '@clay/core';

// A joiner between emoji makes one emoji of them, in a line of a file as anywhere; alone it shows nothing.
const SHOWN = new RegExp(String.raw`(?!(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))` + UNSEEN.source, 'gu');

/** Each unseen character shows as one of its own, one cell wide, so text from outside Clay cannot drive the terminal or look like other text. */
export function printable(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll(SHOWN, (unseen) => {
    const code = unseen.codePointAt(0)!;
    if (code < 0x20) return String.fromCodePoint(0x24_00 + code);
    return code === 0x7f ? '\u2421' : '\uFFFD';
  });
}

/** Where an error was thrown, with what it says, or undefined where that is not known. */
const stackIn = (error: unknown) => (error instanceof Error && typeof error.stack === 'string' ? error.stack : undefined);

/** What was thrown says, with where it was thrown, where that is known. A stack leaves out what an aggregate error holds. */
export function stackOf(error: unknown): string {
  return readable(() => {
    const stack = stackIn(error);
    if (stack === undefined) return reasonOf(error);

    const held = heldReasons(error);
    return held === undefined ? stack : `${stack}\nIt holds: ${held}`;
  });
}

/** What an error says, printable. */
export function messageOf(error: unknown): string {
  return printable(reasonOf(error));
}

/** A name as a configuration writes it, quoted when it is not one a configuration can write bare. */
export function attributeName(name: string): string {
  return spelledAsName(name) ? name : jsonText(name);
}
