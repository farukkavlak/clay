import { describe, expect, it } from 'vitest';

import { utf8Text } from '../src/utf8Text';

const bytes = (...parts: (string | number[])[]) => Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'utf8') : Buffer.from(part))));

describe('utf8Text', () => {
  it('reads UTF-8 as it is, a byte order mark kept', () => {
    expect(utf8Text(bytes('﻿a = "ş"\n'), 'main.clay')).toBe('﻿a = "ş"\n');
  });

  it('refuses a byte that is no UTF-8, naming the file and its line', () => {
    expect(() => utf8Text(bytes('a = 1\nb = "', [0xfe], '"\n'), 'main.clay')).toThrow('main.clay line 2 is not UTF-8 text');
  });

  it('refuses a character cut off before the line ends, on that line', () => {
    expect(() => utf8Text(bytes('a = "', [0xc5], '\nb = 1\n'), 'main.clay')).toThrow('main.clay line 1 is not UTF-8 text');
  });

  it('finds a bad last line with no newline after it', () => {
    expect(() => utf8Text(bytes('a = 1\n\n', [0xff]), 'x')).toThrow('x line 3 is not UTF-8 text');
  });

  it('reads only the bytes of a view, not the rest of the memory under it', () => {
    expect(utf8Text(new Uint8Array([0xff, 0x61, 0x62, 0xff]).subarray(1, 3), 'x')).toBe('ab');
  });
});
