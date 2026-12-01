import { isRecord, StateStore, StoreSetting } from '@clay/provider';
import { inspect } from 'node:util';

import { CheckedStore, Guard, isObject } from './CheckedStore';
import { checkObjectKey } from './objectKey';
import { checkNames, checkNoSecrets, Environment, requiredText, Settings, urlOf } from './settings';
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

function problemOf(store: unknown): string | undefined {
  if (!isObject(store)) return 'is no object';
  if (typeof store.open !== 'function') return 'has no function "open"';
  if (!isRecord(store.settings)) return 'has no "settings"';
  if (Object.hasOwn(store.settings, KEY)) return `declares the setting "${KEY}", which is Clay's own`;

  const wrong = Object.entries(store.settings).find(([, setting]) => !isSetting(setting));
  if (wrong !== undefined) return `declares the setting "${wrong[0]}" in a way Clay does not know`;

  return areSecrets(store.secrets) ? undefined : 'has "secrets" that do not map names to texts';
}

function storeNamed(settings: Settings, { package: pkg, stores }: PackageStores): StateStore {
  if (!isRecord(stores)) return settings.cannotUse(`package "${pkg}" gives no object of state stores`);

  const { type } = settings;
  const store = Object.hasOwn(stores, type) ? stores[type] : undefined;
  if (store === undefined) {
    const has = Object.keys(stores).map((name) => `"${name}"`);
    return settings.cannotUse(`package "${pkg}" has no state store "${type}"${has.length > 0 ? `; it has ${has.join(', ')}` : ''}`);
  }

  const problem = problemOf(store);
  return problem === undefined ? (store as unknown as StateStore) : settings.cannotUse(`state store "${type}" of package "${pkg}" ${problem}`);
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

/** What the store's own code throws, which may be anything. */
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message || error.name : inspect(error));

/** The store's own code runs in `work`, so it may throw anything; what Clay or the store refuses is placed already. */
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
    if (refused !== undefined && error === refused) throw error;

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
    const opened: unknown = declared.open({ key, values: { ...values }, env: { ...env }, refuse: refuseValue });
    const store = new CheckedStore(opened, from.guard);
    const tooLong = store.tooLong(`${key}.lock`);
    if (tooLong !== undefined) refuseValue(KEY, `would give its lock ${tooLong}`);

    return new StoreBackend(store, key, { package: from.package, type: settings.type, where: store.place(key), settings: { key, ...values } });
  });
}
