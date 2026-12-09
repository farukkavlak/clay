import { RETRY_LIMITS } from '@clay/http';
import type { Retry } from '@clay/http';
import type { ProviderKit } from '@clay/provider';

const named = (name: string) => `provider "http" "${name}"`;

/** `later` where the value is not known until apply; the default where the block leaves it out. */
function wholeIn({ ExactNumber, NumberError, isUnknown }: ProviderKit, config: Record<string, unknown>, name: string): number | 'later' {
  const { fallback, least, most, unit } = RETRY_LIMITS[name];
  const written = config[name];
  if (isUnknown(written)) return 'later';
  if (!(written instanceof ExactNumber)) return fallback;

  let value: number;
  try {
    value = written.toSafeInteger();
  } catch (error) {
    if (error instanceof NumberError) throw new Error(`${named(name)} is ${written.toString()}, which is not a whole number`, { cause: error });

    throw error;
  }
  if (value < least || value > most) throw new Error(`${named(name)} is ${value}; it takes ${least} to ${most} ${unit}`);

  return value;
}

const known = (value: number | 'later', name: string) => (value === 'later' ? RETRY_LIMITS[name].fallback : value);

/** How a request to the API is tried, as the block sets it. A value not known yet takes its default until the apply configures again. */
export function retryIn(kit: ProviderKit, config: Record<string, unknown>): Retry {
  const [max, waitMin, waitMax, timeout] = ['retry_max', 'retry_wait_min', 'retry_wait_max', 'timeout'].map((name) => wholeIn(kit, config, name));
  if (waitMin !== 'later' && waitMax !== 'later' && waitMin > waitMax) throw new Error(`${named('retry_wait_min')} is ${waitMin}, longer than retry_wait_max, ${waitMax}`);

  return {
    max: known(max, 'retry_max'),
    waitMin: known(waitMin, 'retry_wait_min'),
    waitMax: known(waitMax, 'retry_wait_max'),
    timeout: known(timeout, 'timeout'),
  };
}
