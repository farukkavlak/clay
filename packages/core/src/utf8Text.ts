import { isUtf8 } from 'node:buffer';

const NEWLINE = 0x0a;

/** A newline byte is never part of a longer UTF-8 character, so each line can be checked alone. */
function firstBadLine(bytes: Buffer): number {
  let line = 1;
  let start = 0;
  for (;;) {
    const found = bytes.indexOf(NEWLINE, start);
    const end = found === -1 ? bytes.length : found;
    if (!isUtf8(bytes.subarray(start, end))) return line;

    start = end + 1;
    line++;
  }
}

/** The text `bytes` hold, refused where a byte is no UTF-8, as reading it would put U+FFFD in its place. */
export function utf8Text(bytes: Uint8Array, name: string): string {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!isUtf8(buffer)) throw new Error(`${name} line ${firstBadLine(buffer)} is not UTF-8 text`);

  return buffer.toString('utf8');
}
