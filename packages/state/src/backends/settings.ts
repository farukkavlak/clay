import { ExactNumber } from '@clay/provider';
import { BackendBlock, ConfigError, spellBackend } from '@clay/parser';

/** The process environment, passed in so a backend reads no global. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** What a backend is built from: the block in the configuration, or the record `init` wrote. Both are checked the same way. */
export interface Settings {
  readonly type: string;
  /** As a message names it. */
  readonly backend: string;
  readonly names: readonly string[];
  /** Undefined where none is given. */
  text(name: string): string | undefined;
  /** Undefined where none is given. */
  number(name: string): ExactNumber | undefined;
  /** Undefined where none is given. */
  flag(name: string): boolean | undefined;
  /** Refuses the value of `name`, or the backend as a whole. */
  refuse(problem: string, name?: string): never;
  /** Stops at what `init` may have written, the value of `name` or the backend as a whole, which names something gone or wrong since. */
  cannotUse(problem: string, name?: string, cause?: unknown): never;
}

/** An empty variable counts as unset, as `export NAME=` is how a shell often clears one. */
export const variable = (env: Environment, name: string) => (env[name] === '' ? undefined : env[name]);

/** Own names only, so a setting named `constructor` is not one every object has. */
const writtenAt = ({ attributes }: BackendBlock, name: string) => (Object.hasOwn(attributes, name) ? attributes[name] : undefined);

/** A string written out, since the state has to be found before anything has a value. */
function textOf(block: BackendBlock, name: string): string | undefined {
  const at = writtenAt(block, name);
  if (at === undefined) return undefined;

  const of = `${name} of ${spellBackend(block)}`;
  if (at.type !== 'String') throw new ConfigError(`${of} is a string written out`, at.position);
  if (at.value === '') throw new ConfigError(`${of} must not be empty`, at.position);

  return at.value;
}

function numberOf(block: BackendBlock, name: string): ExactNumber | undefined {
  const at = writtenAt(block, name);
  if (at === undefined) return undefined;
  if (at.type !== 'Number') throw new ConfigError(`${name} of ${spellBackend(block)} is a number written out`, at.position);

  return at.value;
}

function flagOf(block: BackendBlock, name: string): boolean | undefined {
  const at = writtenAt(block, name);
  if (at === undefined) return undefined;
  if (at.type !== 'Boolean') throw new ConfigError(`${name} of ${spellBackend(block)} is true or false written out`, at.position);

  return at.value;
}

export function blockSettings(block: BackendBlock): Settings {
  const refuse = (problem: string, name?: string, cause?: unknown): never => {
    const at = name === undefined ? undefined : writtenAt(block, name);
    throw new ConfigError(problem, (at ?? block.backendType).position, {}, { cause });
  };

  return {
    type: block.backendType.value,
    backend: spellBackend(block),
    names: Object.keys(block.attributes),
    text: (name) => textOf(block, name),
    number: (name) => numberOf(block, name),
    flag: (name) => flagOf(block, name),
    refuse,
    cannotUse: refuse,
  };
}

export const unwritten = (record: string) => new Error(`${record} is not what \`clay init\` writes; remove it and run \`clay init\``);

/** A record that does not build a backend of Clay's own was not written by `init`, whatever is wrong with it. A package may have changed since, so what it refuses is said. */
export function recordSettings(type: string, values: Readonly<Record<string, unknown>>, record: string, ofPackage: boolean): Settings {
  const refuse = (problem: string): never => {
    throw ofPackage ? new Error(`${record}: ${problem}`) : unwritten(record);
  };
  const another = 'a setting has another type than the package takes';
  const textIn = (value: unknown): string => (typeof value === 'string' && value !== '' ? value : refuse(another));
  const numberIn = (value: unknown): ExactNumber => (Number.isSafeInteger(value) ? ExactNumber.parse(String(value)) : refuse(another));
  const flagIn = (value: unknown): boolean => (typeof value === 'boolean' ? value : refuse(another));

  return {
    type,
    backend: `backend "${type}"`,
    names: Object.keys(values),
    text: (name) => (Object.hasOwn(values, name) ? textIn(values[name]) : undefined),
    number: (name) => (Object.hasOwn(values, name) ? numberIn(values[name]) : undefined),
    flag: (name) => (Object.hasOwn(values, name) ? flagIn(values[name]) : undefined),
    refuse,
    cannotUse: (problem, _name, cause) => {
      throw new Error(problem, { cause });
    },
  };
}

/** A text setting the backend cannot do without. */
export function requiredText(settings: Settings, name: string): string {
  const value = settings.text(name);
  if (value === undefined) settings.refuse(`${settings.backend} needs "${name}"`);

  return value;
}

/** Refuses a credential written in the block, which would be checked in with it. `secrets` maps each name to where it is read from instead. */
export function checkNoSecrets(settings: Settings, secrets: ReadonlyMap<string, string>): void {
  for (const name of settings.names) {
    const holder = secrets.get(name);
    if (holder !== undefined) settings.refuse(`${name} of ${settings.backend} is read from ${holder}, never from the configuration, which is checked in`, name);
  }
}

function parsed(settings: Settings, value: string, name: string): URL {
  try {
    return new URL(value);
  } catch (error) {
    if (error instanceof TypeError) settings.refuse(`${name} of ${settings.backend} is "${value}", which is not a URL`, name);

    throw error;
  }
}

/** Credentials in the address would be printed in every message that names where the state is. */
function urlProblem(url: URL): 'scheme' | 'credentials' | undefined {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'scheme';
  if (url.username !== '' || url.password !== '') return 'credentials';

  return undefined;
}

/** The value is left out of the refusal of credentials, which would print them. */
export function urlOf(settings: Settings, value: string, name: string): URL {
  const url = parsed(settings, value, name);
  const problem = urlProblem(url);
  if (problem === 'scheme') settings.refuse(`${name} of ${settings.backend} is "${value}", and only http and https are taken`, name);
  if (problem === 'credentials') settings.refuse(`${name} of ${settings.backend} holds credentials, which would be printed wherever the address is`, name);

  return url;
}

/** Refuses a setting the backend does not take. */
export function checkNames(settings: Settings, takes: readonly string[]): void {
  for (const name of settings.names)
    if (!takes.includes(name)) settings.refuse(`${settings.backend} takes only ${takes.map((known) => `"${known}"`).join(', ')}, not "${name}"`, name);
}
