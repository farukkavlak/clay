/** Grapheme clusters, so an accented letter or a multi-code-point emoji counts as one. A text may be long, so none are listed. */
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** Outside Latin text, its punctuation and currency signs, none of which joins the one beside it, but for a line feed after a carriage return. */
const MAY_JOIN = /[^\t\r\n -~\u00A0-\u02FF\u2010-\u2027\u20A0-\u20BF]/;

function lineEndsIn(text: string): number {
  let count = 0;
  for (let at = text.indexOf('\r\n'); at !== -1; at = text.indexOf('\r\n', at + 2)) count++;

  return count;
}

/** How many characters `text` holds, counted up to `most`. */
export function countCharacters(text: string, most = Infinity): number {
  if (!MAY_JOIN.test(text)) return Math.min(text.length - lineEndsIn(text), most);

  const characters = graphemes.segment(text)[Symbol.iterator]();
  let count = 0;
  while (count < most && !characters.next().done) count++;

  return count;
}

export function firstCharacters(text: string, most: number): string {
  let count = 0;
  for (const { index } of graphemes.segment(text)) {
    if (count === most) return text.slice(0, index);
    count++;
  }

  return text;
}
