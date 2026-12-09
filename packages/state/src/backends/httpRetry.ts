import { Retry, RETRY_LIMITS } from '@clay/http';
import { NumberError } from '@clay/provider';

import { Settings } from './settings';

function whole(settings: Settings, name: string): number {
  const { fallback, least, most, unit } = RETRY_LIMITS[name];
  const written = settings.number(name);
  if (written === undefined) return fallback;

  let value: number;
  try {
    value = written.toSafeInteger();
  } catch (error) {
    if (error instanceof NumberError) settings.refuse(`${name} of backend "http" is ${written.toString()}, which is not a whole number`, name);

    throw error;
  }
  if (value < least || value > most) settings.refuse(`${name} of backend "http" is ${value}, and it takes ${least} to ${most} ${unit}`, name);

  return value;
}

export function retryFrom(settings: Settings): Retry {
  const max = whole(settings, 'retry_max');
  const waitMin = whole(settings, 'retry_wait_min');
  const waitMax = whole(settings, 'retry_wait_max');
  const timeout = whole(settings, 'timeout');
  if (waitMin > waitMax) settings.refuse(`retry_wait_min of backend "http" is ${waitMin}, longer than retry_wait_max, ${waitMax}`, 'retry_wait_min');

  return { max, waitMin, waitMax, timeout };
}
