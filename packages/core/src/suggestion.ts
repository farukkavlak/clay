/** Edits from `a` to `b`, a swap of two letters side by side counted as one, as a typo makes it. */
function edits(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));

  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + change);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }

  return rows[a.length][b.length];
}

/** The most edits a typo makes: one in a name of three letters or fewer, where two would make it another name, and two in a longer one. */
const mostFor = (given: string) => (given.length <= 3 ? 1 : 2);

/** The name of `names` closest to `given`, the first written where two are as close; none is close enough when it is no typo of one. */
export function closestName(given: string, names: Iterable<string>): string | undefined {
  let best: { name: string; edits: number } | undefined;
  for (const name of names) {
    const found = edits(given, name);
    // Fewer edits than letters, so a one-letter name is no typo of any other.
    if (found > 0 && found <= mostFor(given) && found < given.length && (best === undefined || found < best.edits)) best = { name, edits: found };
  }

  return best?.name;
}

/** `; did you mean "x"?` after a message about a name no one declares, or nothing where none is close. */
export function didYouMean(given: string, names: Iterable<string>, spell: (name: string) => string = (name) => name): string {
  const name = closestName(given, names);

  return name === undefined ? '' : `; did you mean "${spell(name)}"?`;
}
