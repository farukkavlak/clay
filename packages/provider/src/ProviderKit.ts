import { own } from './AttributePath';
import { ExactNumber, NumberError } from './ExactNumber';
import { planFromSchema } from './Provider';
import type { Provider } from './Provider';
import { types } from './Type';
import { containsUnknown, isUnknown, UNKNOWN } from './unknown';

/** What Clay hands a provider to work with. A copy of these a provider brings itself is not the engine's: its `UNKNOWN` is another symbol and its `ExactNumber` another class. */
export interface ProviderKit {
  readonly ExactNumber: typeof ExactNumber;
  readonly NumberError: typeof NumberError;
  readonly UNKNOWN: typeof UNKNOWN;
  readonly containsUnknown: typeof containsUnknown;
  readonly isUnknown: typeof isUnknown;
  readonly own: typeof own;
  readonly planFromSchema: typeof planFromSchema;
  readonly types: typeof types;
}

/** A provider package: makes a new instance of its provider from the values the engine uses. */
export type ProviderPackage = (kit: ProviderKit) => Provider;

/** One object for every provider. */
export const kit: ProviderKit = Object.freeze({ ExactNumber, NumberError, UNKNOWN, containsUnknown, isUnknown, own, planFromSchema, types });
