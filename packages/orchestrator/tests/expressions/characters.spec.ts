import { describe, expect, it } from 'vitest';

import { countCharacters, firstCharacters } from '../../src/expressions/characters';

const segmented = (text: string) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].length;

const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';

describe('the characters of a text', () => {
  it('are counted right in plain text, whichever stand side by side', () => {
    const plain = Array.from({ length: 0x21_00 }, (_, code) => String.fromCodePoint(code)).filter((character) =>
      /[\t\r\n -~\u00A0-\u02FF\u2010-\u2027\u20A0-\u20BF]/.test(character)
    );
    const pairs = plain.flatMap((one) => plain.map((other) => one + other)).join('');

    expect(countCharacters(pairs)).toBe(segmented(pairs));
  });

  it.each([
    ['an empty text', '', 0],
    ['Latin letters', 'şöyle', 5],
    ['a letter and the accent joined to it', 'xe\u0301y', 3],
    ['a joiner after a letter', 'a\u200Db', 2],
    ['a circle joined to a letter', 'a\u20DDb', 2],
    ['a carriage return and the line feed after it', 'a\r\nb', 3],
    ['lines that end in both', 'a\r\nb\r\n\r\n\n\r', 7],
    ['an emoji made of several', `a${FAMILY}b`, 3],
  ])('are counted in %s', (_, text, count) => {
    expect(countCharacters(text)).toBe(count);
    expect(countCharacters(text, 2)).toBe(Math.min(count, 2));
  });

  it.each([
    [0, ''],
    [1, 'e\u0301'],
    [2, `e\u0301${FAMILY}`],
    [3, `e\u0301${FAMILY}z`],
    [9, `e\u0301${FAMILY}z`],
  ])('are cut to the first %i whole', (most, kept) => {
    expect(firstCharacters(`e\u0301${FAMILY}z`, most)).toBe(kept);
  });
});
