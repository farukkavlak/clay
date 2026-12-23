import { ExpectedError } from './ExpectedError';
import { jsonText } from './jsonText';
import { InstanceKey, ModuleAddress, ModuleStep } from './ModuleAddress';
import { isName, NAME_RULE, RESERVED_PREFIXES } from './name';

const KEY_FORM = 'a key is a whole number or a quoted string, as in [0] or ["name"]';

export type Refuse = (reason: string) => never;

export function checkName(name: string, refuse: Refuse): void {
  if (!isName(name)) refuse(`"${name}" is not a name: a name ${NAME_RULE}`);
}

/** A configuration spells each part as a name, so an address with any other could never be planned. */
export function checkNames(module: ModuleAddress, type: string, name: string, refuse: Refuse): void {
  for (const step of module.path) checkName(step.name, refuse);
  if (!isName(type)) refuse(`"${type}" is not a type: a type ${NAME_RULE}`);
  if (RESERVED_PREFIXES.has(type)) refuse(`"${type}" cannot be a type: a reference reads "${type}." as something else`);
  checkName(name, refuse);
}

/** Thrown where text is not an address, so a check can tell a refusal from a bug. */
export class AddressError extends ExpectedError {}

export function invalid(input: string): Refuse {
  return (reason) => {
    throw new AddressError(`Invalid address "${input}": ${reason}`);
  };
}

/** `[0]` or `["name"]`, the string JSON-quoted, so a key with a dot or a quote reads back whole and each key has one spelling. */
function readKey(text: string, refuse: Refuse): InstanceKey {
  const inner = /^\[(.*)]$/s.exec(text)?.[1] ?? refuse(KEY_FORM);

  if (/^(?:0|[1-9]\d*)$/.test(inner)) {
    const index = Number(inner);
    return Number.isSafeInteger(index) ? index : refuse(`a key is at most ${Number.MAX_SAFE_INTEGER}`);
  }

  if (!inner.startsWith('"')) refuse(KEY_FORM);

  let key: unknown;
  try {
    key = JSON.parse(inner);
  } catch (error) {
    if (error instanceof SyntaxError) refuse(KEY_FORM);

    throw error;
  }

  return jsonText(key) === inner ? (key as string) : refuse(`a key is written as [${jsonText(key)}]`);
}

/** A part of an address as text spells it: a word and the key after it, if any. */
interface Segment {
  name: string;
  key?: InstanceKey;
}

/** The index just past the key's `]`; a quoted key may itself hold `]` or `"`. */
function keyEnd(text: string, start: number, refuse: Refuse): number {
  let at = start + 1;

  if (text[at] === '"') {
    at += 1;
    while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
  }

  const close = text.indexOf(']', at);
  return close === -1 ? refuse(KEY_FORM) : close + 1;
}

function readSegment(text: string, at: number, refuse: Refuse): { segment: Segment; next: number } {
  const stop = text.slice(at).search(/[.[]/);
  const end = stop === -1 ? text.length : at + stop;
  const name = text.slice(at, end);
  if (name === '') refuse('a part of it is empty');

  if (text[end] !== '[') return { segment: { name }, next: end + 1 };

  const close = keyEnd(text, end, refuse);
  if (close < text.length && text[close] !== '.') refuse(KEY_FORM);

  return { segment: { name, key: readKey(text.slice(end, close), refuse) }, next: close + 1 };
}

export function readSegments(text: string, refuse: Refuse): Segment[] {
  const segments: Segment[] = [];

  for (let at = 0; at <= text.length; ) {
    const { segment, next } = readSegment(text, at, refuse);
    segments.push(segment);
    at = next;
  }

  return segments;
}

export function readModules(segments: Segment[], refuse: Refuse): { module: ModuleAddress; rest: Segment[] } {
  const path: ModuleStep[] = [];
  let read = 0;

  while (segments[read]?.name === 'module' && segments[read].key === undefined) {
    path.push(segments[read + 1] ?? refuse('a module needs a name after "module"'));
    read += 2;
  }

  return { module: new ModuleAddress(path), rest: segments.slice(read) };
}
