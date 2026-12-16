import { isUtf8 } from 'node:buffer';

/** The text `bytes` hold, or `null` where they are not UTF-8: decoding would put U+FFFD in place of each bad byte. */
export const textOf = (bytes: Buffer): string | null => (isUtf8(bytes) ? bytes.toString('utf8') : null);
