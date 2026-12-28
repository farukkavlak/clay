import { askOutsideNow, isExpected, OutsideError, reasonOf } from '@clay/core';
import { isRecord, OpenRequest, StateStore, StoreSetting } from '@clay/provider';

import { CheckedStore, Guard } from './CheckedStore';
import { checkObjectKey } from './objectKey';
import { checkNames, checkNoSecrets, Environment, requiredText, Settings, urlOf } from './settings';
import { isObject } from './storeAnswer';
import { StoreBackend } from './StoreBackend';

/** The stores a package gives, as it gave them. */
export interface PackageStores {
  readonly package: string;
  readonly stores: unknown;
  readonly guard: Guard;
}

const KEY = 'key';

/** The type of value a setting's default has. */
const DEFAULTS = new Map<unknown, string>([
  ['text', 'string'],
  ['url', 'string'],
  ['flag', 'boolean'],
]);

function isSetting(setting: unknown): setting is StoreSetting {
  if (!isRecord(setting) || !DEFAULTS.has(setting.type)) return false;
  if (setting.required !== undefined && typeof setting.required !== 'boolean') return false;

  // An empty text is refused in a block and in the record, so it is no default either.
  return setting.default === undefined || (typeof setting.default === DEFAULTS.get(setting.type) && setting.default !== '');
}

const areSecrets = (secrets: unknown) => secrets === undefined || (isRecord(secrets) && Object.values(secrets).every((holder) => typeof holder === 'string'));

/** A copy of the record, or what is there in place of one. */
const copyOf = (value: unknown): unknown => (isRecord(value) ? { ...value } : value);

/** What a store declares, each part read once into an object of Clay's own, as reading it runs the package's code. */
function declaredIn(store: unknown): unknown {
  if (!isObject(store)) return undefined;

  const { settings, secrets, open } = store;
  const each = isRecord(settings) ? Object.fromEntries(Object.entries(settings).map(([name, setting]) => [name, copyOf(setting)])) : settings;
  return { settings: each, secrets: copyOf(secrets), open: typeof open === 'function' ? (request: OpenRequest): unknown => Reflect.apply(open, store, [request]) : undefined };
}

function problemOf(store: unknown): string | undefined {
  if (!isObject(store)) return 'is no object';
  if (typeof store.open !== 'function') return 'has no function "open"';
  if (!isRecord(store.settings)) return 'has no "settings"';
  if (Object.hasOwn(store.settings, KEY)) return `declares the setting "${KEY}", which is Clay's own`;

  const wrong = Object.entries(store.settings).find(([, setting]) => !isSetting(setting));
  if (wrong !== undefined) return `declares the setting "${wrong[0]}" in a way Clay does not know`;

  return areSecrets(store.secrets) ? undefined : 'has "secrets" that do not map names to texts';
}

/** What `read` takes from what the package gives; `what` names it where reading it throws. */
function readIn<T>(settings: Settings, what: string, read: () => T): T {
  try {
    return askOutsideNow(read);
  } catch (error) {
    if (!(error instanceof OutsideError)) throw error;
    return settings.cannotUse(`${what} cannot be read`, undefined, error);
  }
}

function storeNamed(settings: Settings, { package: pkg, stores }: PackageStores): StateStore {
  const { type } = settings;
  const given = readIn(settings, `package "${pkg}" gives state stores that`, () =>
    isRecord(stores) ? { names: Object.keys(stores), store: Object.hasOwn(stores, type) ? stores[type] : undefined } : undefined
  );
  if (given === undefined) return settings.cannotUse(`package "${pkg}" gives no object of state stores`);

  const { names, store } = given;
  if (store === undefined) {
    const has = names.map((name) => `"${name}"`);
    return settings.cannotUse(`package "${pkg}" has no state store "${type}"${has.length > 0 ? `; it has ${has.join(', ')}` : ''}`);
  }

  const named = `state store "${type}" of package "${pkg}"`;
  const declared = readIn(settings, named, () => declaredIn(store));
  const problem = problemOf(declared);
  return problem === undefined ? (declared as StateStore) : settings.cannotUse(`${named} ${problem}`);
}

function valueOf(settings: Settings, name: string, setting: StoreSetting): string | boolean | undefined {
  const value = (setting.type === 'flag' ? settings.flag(name) : settings.text(name)) ?? setting.default;
  if (value === undefined && setting.required) settings.refuse(`${settings.backend} needs "${name}"`);

  return setting.type === 'url' && typeof value === 'string' ? urlOf(settings, value, name).href : value;
}

/** The block as the store declares it, so a name it does not take or a credential is never handed on. */
function checkedValues(settings: Settings, store: StateStore): Readonly<Record<string, string | boolean>> {
  checkNoSecrets(settings, new Map(Object.entries(store.secrets ?? {})));
  checkNames(settings, [...Object.keys(store.settings), KEY]);

  return Object.fromEntries(
    Object.entries(store.settings).flatMap(([name, setting]) => {
      const value = valueOf(settings, name, setting);
      return value === undefined ? [] : [[name, value] as const];
    })
  );
}

/** What Clay or the store refuses is placed already. */
function placed<T>(settings: Settings, work: (refuse: Settings['refuse']) => T): T {
  let refused: unknown;
  const refuse = (problem: string, name?: string): never => {
    try {
      return settings.refuse(problem, name);
    } catch (error) {
      refused = error;
      throw error;
    }
  };

  try {
    return work(refuse);
  } catch (error) {
    const thrown = error instanceof OutsideError ? error.thrown : error;
    if (refused !== undefined && thrown === refused) throw refused;
    if (!isExpected(error)) throw error;

    return settings.cannotUse(reasonOf(error), undefined, error);
  }
}

/** A backend on a store of a package. Its lock, workspaces and key are Clay's own. */
export function storeFrom(settings: Settings, env: Environment, from: PackageStores): StoreBackend {
  const declared = storeNamed(settings, from);
  const values = checkedValues(settings, declared);
  const key = requiredText(settings, KEY);
  checkObjectKey(settings, key);

  return placed(settings, (refuse) => {
    const refuseValue = (name: string, problem: string) => refuse(`${name} of ${settings.backend} ${problem}`, name);
    // Copies, so nothing the store adds to what it is handed is recorded.
    const opened: unknown = askOutsideNow(() => declared.open({ key, values: { ...values }, env: { ...env }, refuse: refuseValue }));
    const store = new CheckedStore(opened, from.guard);
    const tooLong = store.tooLong(`${key}.lock`);
    if (tooLong !== undefined) refuseValue(KEY, `would give its lock ${tooLong}`);

    return new StoreBackend(store, key, { package: from.package, type: settings.type, where: store.place(key), settings: { key, ...values } });
  });
}
