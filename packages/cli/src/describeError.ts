import { isExpected } from '@clay/core';
import { ConfigFiles } from '@clay/orchestrator';
import { ConfigError, PlacedBug, Position } from '@clay/parser';
import { FailedWithLocksLeft, LockMayBeLeft } from '@clay/state';

import { messageOf, printable, stackOf } from './printable';

/** Undefined if the file is unreadable now; the original error matters more than the source line. */
function currentContent(file: string, files: ConfigFiles): string | undefined {
  try {
    return files.read(file);
  } catch (error) {
    if (typeof (error as NodeJS.ErrnoException).code === 'string') return undefined;

    throw error;
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// JS has no East_Asian_Width property, so these are the common wide ranges: a rarer wide character still counts one cell.
const WIDE = new RegExp(
  [
    String.raw`\p{Emoji_Presentation}|\uFE0F`,
    // Halfwidth kana and jamo are in these scripts but show in one cell.
    String.raw`(?![\uFF61-\uFFDC])(?:\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul})`,
    // CJK punctuation and fullwidth forms.
    String.raw`[\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]`,
  ].join('|'),
  'u'
);

/** Where `column` starts in `line`. A column counts code points, and a line may be too long to list them. */
function offsetOf(line: string, column: number): number {
  let at = 0;
  for (let left = column - 1; left > 0 && at < line.length; left--) at += line.codePointAt(at)! > 0xff_ff ? 2 : 1;

  return at;
}

const LONG_LINE = 200;

/** The part of a long line around `column`, cut between whole characters, and the column within that part. */
function partAround(line: string, column: number): { part: string; column: number } {
  if (line.length <= LONG_LINE) return { part: line, column };

  const characters = graphemes.segment(line);
  const at = offsetOf(line, column);
  const start = characters.containing(Math.max(0, at - LONG_LINE / 2))?.index ?? line.length;
  const last = characters.containing(at + LONG_LINE / 2 - 1);
  const end = last ? last.index + last.segment.length : line.length;

  const before = (start > 0 ? '...' : '') + line.slice(start, at);
  const after = line.slice(at, end) + (end < line.length ? '...' : '');

  return { part: before + after, column: [...before].length + 1 };
}

/**
 * As wide as `line` shows before `column`, keeping its tabs, since how wide a tab shows is up to the terminal.
 * A column inside a character points at the whole character.
 */
function blankUnder(line: string, column: number): string {
  const end = offsetOf(line, column);
  const before = [...graphemes.segment(line)].filter(({ index, segment }) => index + segment.length <= end);

  return before.map(({ segment }) => (segment === '\t' ? '\t' : WIDE.test(segment) ? '  ' : ' ')).join('');
}

function sourceLine(position: Position, files: ConfigFiles): string | undefined {
  const line = currentContent(position.file, files)?.split(/\r?\n/)[position.line - 1];
  if (line === undefined) return undefined;

  const { part, column } = partAround(line, position.column);
  // One code point for one, so the column still holds, and graphemes are counted as they show.
  const shown = printable(part);

  const gutter = `  ${position.line}: `;

  return `${gutter}${shown}\n${' '.repeat(gutter.length)}${blankUnder(shown, column)}^`;
}

export const LOCK_LEFT = 'The lock could not be released:';

/** Where an error came up: the file and line `on` leads to, the line itself, and the module. */
function placeOf({ position, block, module }: ConfigError | PlacedBug, on: string, files: ConfigFiles): (string | undefined)[] {
  const inBlock = block ? `, in ${block}` : '';

  return [`  ${on} ${position.file} line ${position.line}${inBlock}:`, sourceLine(position, files), module ? `  in ${module}` : undefined];
}

const paragraphs = (parts: (string | undefined)[]) => printable(parts.filter((part) => part !== undefined).join('\n\n'));

/** A bug in Clay, with where in its code it was thrown, and what it was working on, which need not be at fault. */
function describeBug(error: unknown, files: ConfigFiles): string {
  const placed = error instanceof PlacedBug;
  const place = placed ? placeOf(error, 'while working on', files) : [];

  return paragraphs(['this is a bug in Clay, not in your configuration.', ...place, stackOf(placed ? error.bug : error)]);
}

const bugsIn = (error: unknown): unknown[] => {
  if (error instanceof LockMayBeLeft) return error.failures.flatMap((failure) => bugsIn(failure));

  return isExpected(error) ? [] : [error];
};

/** What to do about a lock that may be left, then each bug in Clay that left it, with where it was thrown. */
export function describeLockLeft(error: unknown): string {
  const bugs = bugsIn(error).map((bug) => paragraphs(['The cause is a bug in Clay, not in your configuration:', stackOf(bug)]));

  return [messageOf(error), ...bugs].join('\n\n');
}

/** Printable, since the message, the line and the path come from outside Clay. */
export function describeError(error: unknown, files: ConfigFiles): string {
  if (error instanceof FailedWithLocksLeft) return [describeError(error.failure, files), ...error.locksLeft.map((left) => `${LOCK_LEFT} ${describeLockLeft(left)}`)].join('\n\n');
  if (error instanceof LockMayBeLeft) return describeLockLeft(error);
  if (error instanceof ConfigError) return paragraphs([error.message, ...placeOf(error, 'on', files)]);

  return isExpected(error) ? messageOf(error) : describeBug(error, files);
}
