/** What a reference can spell after a dot, so every declared name can be referenced. */
const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** Reference prefixes, so no resource type or for name may use them. */
export const RESERVED_PREFIXES = new Set(['module', 'var', 'local', 'data', 'count', 'each', 'path', 'self', 'clay']);

/** How a name is written, for the message that refuses one. */
export const NAME_RULE = 'starts with a letter or underscore, then letters, digits, underscores and dashes';

/** A name spelled like one could never be referenced. */
const KEYWORDS = new Set(['true', 'false', 'null']);

// A DNS label, since the name goes into paths and resource names; lowercase, as a macOS disk does not tell cases apart.
const WORKSPACE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const isWorkspaceName = (name: string) => WORKSPACE_NAME.test(name);

/** Whether a reference reads `text` after a dot as a name, a keyword such as `true` too. */
export function spelledAsName(text: string): boolean {
  return NAME.test(text);
}

/** A name a configuration can declare. */
export function isName(name: string): boolean {
  return spelledAsName(name) && !KEYWORDS.has(name);
}
