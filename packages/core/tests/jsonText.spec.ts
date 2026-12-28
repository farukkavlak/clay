import { describe, expect, it } from 'vitest';

import { jsonText } from '../src/jsonText';

const RAW = '\u007F\u0085\u061C\u200E\u200F\u202A\u202E\u2066\u2069';

describe('jsonText', () => {
  it('escapes DEL, C1 and every direction control JSON.stringify leaves raw', () => {
    expect(jsonText(RAW)).toBe(String.raw`"\u007f\u0085\u061c\u200e\u200f\u202a\u202e\u2066\u2069"`);
  });

  it('escapes them in a key as in a value, and reads back as the same value', () => {
    const value = { [RAW]: [RAW] };

    expect(JSON.parse(jsonText(value))).toEqual(value);
  });

  it.each([
    ['a zero-width space', '\u200B', String.raw`\u200b`],
    ['a soft hyphen', '\u00AD', String.raw`\u00ad`],
    ['a byte order mark', '\uFEFF', String.raw`\ufeff`],
    ['a word joiner', '\u2060', String.raw`\u2060`],
    ['a joiner between emoji', '\u200D', String.raw`\u200d`],
    ['a line separator', '\u2028', String.raw`\u2028`],
    ['a paragraph separator', '\u2029', String.raw`\u2029`],
    ['a Hangul filler, a letter that is blank', '\u3164', String.raw`\u3164`],
    ['the blank Braille pattern', '\u2800', String.raw`\u2800`],
  ])('escapes %s, which shows nothing, so text with it looks like text without', (_, raw, escaped) => {
    expect(jsonText(`x${raw}`)).toBe(`"x${escaped}"`);
  });

  it('escapes one past U+FFFF as the two halves JSON writes it in', () => {
    expect(jsonText('x\u{E0067}')).toBe(String.raw`"x\udb40\udc67"`);
  });

  it('reads back as the same value, whatever character it holds', () => {
    const every = Array.from({ length: 0x11_00_00 }, (_, code) => (code >= 0xd8_00 && code <= 0xdf_ff ? '' : String.fromCodePoint(code))).join('');

    expect(JSON.parse(jsonText(every)) === every).toBe(true);
  });

  it('escapes a character wherever it stands in a long text', () => {
    const tag = '\u{E0067}';

    for (let before = 65_530; before < 65_540; before++) {
      const text = `${'x'.repeat(before)}${tag}${'y'.repeat(70_000)}${tag}`;
      expect(jsonText(text) === `"${text.replaceAll(tag, String.raw`\udb40\udc67`)}"`, `${before} before it`).toBe(true);
    }
  });

  it('leaves the characters that are not controls as they are', () => {
    expect(jsonText('a\u00A0ü\u202Fb ş \u{1F44D}')).toBe('"a\u00A0ü\u202Fb ş \u{1F44D}"');
  });

  it('indents as asked', () => {
    expect(jsonText({ a: 1 }, 2)).toBe('{\n  "a": 1\n}');
  });
});
