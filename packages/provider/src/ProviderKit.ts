import { own } from './AttributePath';
import { ExactNumber, NumberError } from './ExactNumber';
import { Refusal } from './Refusal';
import { planFromSchema } from './Provider';
import type { Provider } from './Provider';
import { NoAnswer } from './StateStore';
import type { StateStore } from './StateStore';
import { types } from './Type';
import { containsUnknown, isUnknown, UNKNOWN } from './unknown';

/** What Clay hands a provider, or a package's state stores, to work with. A copy of these a provider brings itself is not the engine's: its `UNKNOWN` is another symbol, and its `ExactNumber`, `NoAnswer` and `Refusal` are other classes. */
export interface ProviderKit {
  readonly ExactNumber: typeof ExactNumber;
  readonly NoAnswer: typeof NoAnswer;
  readonly NumberError: typeof NumberError;
  readonly Refusal: typeof Refusal;
  readonly UNKNOWN: typeof UNKNOWN;
  readonly containsUnknown: typeof containsUnknown;
  readonly isUnknown: typeof isUnknown;
  readonly own: typeof own;
  readonly planFromSchema: typeof planFromSchema;
  readonly types: typeof types;
}

/** Where a run is. A relative path in the configuration names a file from `root`, the directory of the root module. */
export interface RunPlace {
  readonly root: string;
}

/** A provider package: makes a new instance of its provider from the values the engine uses. */
export type ProviderPackage = (kit: ProviderKit, place: RunPlace) => Provider;

/** What a package exports as `stores`: each store by the name a backend block gives it. */
export type StoresPackage = (kit: ProviderKit) => Readonly<Record<string, StateStore>>;

/** One object for every provider. */
export const kit: ProviderKit = Object.freeze({ ExactNumber, NoAnswer, NumberError, Refusal, UNKNOWN, containsUnknown, isUnknown, own, planFromSchema, types });
