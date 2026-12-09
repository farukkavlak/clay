import { AttributePath, ExactNumber } from '@clay/provider';

import { EVERY_ITEM, isMarker } from './markers';

const isStep = (step: unknown): step is string | number => typeof step === 'string' || (Number.isInteger(step) && (step as number) >= 0);

function isAttributePath(path: unknown): path is AttributePath {
  return Array.isArray(path) && path.every((step) => isStep(step));
}

/** Every item stands for a place anywhere on the way; any other marker says what the path reaches, so only its last step is one. */
function isSensitivePath(path: unknown): path is AttributePath {
  return Array.isArray(path) && path.every((step, index) => isStep(step) || step === EVERY_ITEM || (index === path.length - 1 && typeof step === 'number' && isMarker(step)));
}

/** Paths to parts of a value: keys and places, no marker. */
export function isAttributePaths(paths: unknown): paths is AttributePath[] {
  return Array.isArray(paths) && paths.every((path) => isAttributePath(path));
}

/** The sensitive marks of a value, each marker where it may stand. */
export function isSensitivePaths(paths: unknown): paths is AttributePath[] {
  return Array.isArray(paths) && paths.every((path) => isSensitivePath(path));
}

/** An index in a path read from a file is a plain number, where every other number read from one is exact. */
export function readPaths(paths: unknown, what: string): unknown {
  if (!Array.isArray(paths)) return paths;

  return paths.map((path: unknown) => (Array.isArray(path) ? path.map((step: unknown) => (step instanceof ExactNumber ? step.toSafeInteger(what) : step)) : path));
}
