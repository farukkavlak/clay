/** An editor may put a byte order mark before JSON, and RFC 8259 lets a reader skip it. */
export const withoutByteOrderMark = (text: string) => (text.startsWith('\uFEFF') ? text.slice(1) : text);
