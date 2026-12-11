import { checkWaits, RETRY_LIMITS, retryValue } from '@clay/http';
import type { Retry } from '@clay/http';
import type { ProviderKit } from '@clay/provider';

import { refusing } from './refusing';

const named = (name: string) => `provider "http" "${name}"`;

/** `later` where the value is not known until apply; the default where the block leaves it out. */
function wholeIn(kit: ProviderKit, config: Record<string, unknown>, name: string): number | 'later' {
  const { ExactNumber, isUnknown } = kit;
  const written = config[name];
  if (isUnknown(written)) return 'later';

  return written instanceof ExactNumber ? retryValue(name, written, refusing(kit, named(name), [name])) : RETRY_LIMITS[name].fallback;
}

const known = (value: number | 'later', name: string) => (value === 'later' ? RETRY_LIMITS[name].fallback : value);

/** How a request to the API is tried, as the block sets it. A value not known yet takes its default until the apply configures again. */
export function retryIn(kit: ProviderKit, config: Record<string, unknown>): Retry {
  const [max, waitMin, waitMax, timeout] = ['retry_max', 'retry_wait_min', 'retry_wait_max', 'timeout'].map((name) => wholeIn(kit, config, name));
  if (waitMin !== 'later' && waitMax !== 'later') checkWaits(waitMin, waitMax, refusing(kit, named('retry_wait_min'), ['retry_wait_min', 'retry_wait_max']));

  return {
    max: known(max, 'retry_max'),
    waitMin: known(waitMin, 'retry_wait_min'),
    waitMax: known(waitMax, 'retry_wait_max'),
    timeout: known(timeout, 'timeout'),
  };
}
