import { ExpectedError } from '@clay/core';
import path from 'node:path';

import { StateBackend } from '../StateBackend';
import { httpFrom } from './httpFrom';
import { LocalBackend } from './LocalBackend';
import { checkNames, Environment, Settings } from './settings';
import { PackageStores, storeFrom } from './storeFrom';
import { checkNotBeside, checkNotWorkspaceState, LOCK_BESIDE, workspaceAt } from './workspaces';

const BESIDE_A_FILE = [...LOCK_BESIDE, '.bak', '.journal', '.tmp', '.unsaved'];

/** The state next to the configuration, which a directory inside another's folder of workspaces would share. */
export function defaultLocal(workingDir: string): LocalBackend {
  const backend = new LocalBackend(workingDir);
  const workspace = workspaceAt(backend.location.split(path.sep));
  if (workspace !== undefined)
    throw new ExpectedError(`${backend.location} is where Clay keeps the state of workspace "${workspace}"; run Clay elsewhere, or name another path in a backend block`);

  return backend;
}

function localFrom(settings: Settings, workingDir: string): StateBackend {
  checkNames(settings, ['path']);

  const file = settings.text('path');
  if (file === undefined) return defaultLocal(workingDir);

  if (file.includes('\0')) settings.refuse('path of backend "local" has a NUL character, which no path holds', 'path');
  // The next load would read the state as configuration, once the write had replaced what was there.
  if (file.toLowerCase().endsWith('.clay')) settings.refuse(`path of backend "local" is "${file}", and a file ending in .clay is configuration`, 'path');

  const parts = path.resolve(workingDir, file).split(path.sep);
  checkNotBeside(settings, 'path', file, parts, BESIDE_A_FILE);
  checkNotWorkspaceState(settings, 'path', file, parts);

  return new LocalBackend(workingDir, file);
}

/** A Map, so `toString` is no backend. */
const BACKENDS = new Map<string, (settings: Settings, workingDir: string, env: Environment) => StateBackend>([
  ['local', localFrom],
  ['http', httpFrom],
]);

/** `from` holds the stores of the package the backend names, where it names one. */
export function build(settings: Settings, workingDir: string, env: Environment, from: PackageStores | undefined): StateBackend {
  if (from !== undefined) return storeFrom(settings, env, from);

  const make = BACKENDS.get(settings.type);
  if (make === undefined)
    settings.refuse(
      `Clay has no backend "${settings.type}"; it has ${[...BACKENDS.keys()].map((type) => `"${type}"`).join(', ')}, and a provider's store has two labels, as backend "aws" "s3"`
    );

  return make(settings, workingDir, env);
}
