import { checkWaits, Retry, RETRY_LIMITS, retryValue } from '@clay/http';

import { Settings } from './settings';

const refusing = (settings: Settings, name: string) => (problem: string) => settings.refuse(`${name} of backend "http" ${problem}`, name);

function whole(settings: Settings, name: string): number {
  const written = settings.number(name);

  return written === undefined ? RETRY_LIMITS[name].fallback : retryValue(name, written, refusing(settings, name));
}

export function retryFrom(settings: Settings): Retry {
  const max = whole(settings, 'retry_max');
  const waitMin = whole(settings, 'retry_wait_min');
  const waitMax = whole(settings, 'retry_wait_max');
  const timeout = whole(settings, 'timeout');
  checkWaits(waitMin, waitMax, refusing(settings, 'retry_wait_min'));

  return { max, waitMin, waitMax, timeout };
}
