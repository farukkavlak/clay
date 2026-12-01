import { ConfigFiles, rootBackend } from '@clay/orchestrator';
import {
  backendFrom,
  BackendChoice,
  checkBackend,
  currentWorkspace,
  DEFAULT_WORKSPACE,
  isSamePlace,
  rememberedBackend,
  rememberedChoice,
  rememberedPackage,
  StateBackend,
  workspaceBackend,
} from '@clay/state';
import { isDeepStrictEqual } from 'node:util';

import { storesOfBlock, storesOfRecord } from './stateStores';

/** The backend the root configuration names, not held to what `init` took: for `validate`, and for `init` itself. */
export async function namedBackend(cwd: string, files: ConfigFiles): Promise<StateBackend> {
  const block = rootBackend(files);
  return backendFrom(block, cwd, process.env, await storesOfBlock(cwd, files, block));
}

async function previousBackend(cwd: string): Promise<StateBackend> {
  return rememberedBackend(cwd, process.env, await storesOfRecord(cwd, rememberedPackage(cwd)));
}

/** What `init` took before, with its backend where the configuration names another place: the package that place needs may be gone otherwise. */
export async function previousPlace(cwd: string, configured: StateBackend): Promise<{ choice: BackendChoice; backend?: StateBackend }> {
  const choice = rememberedChoice(cwd, process.env);
  return isSamePlace(choice, configured.choice) ? { choice } : { choice, backend: await previousBackend(cwd) };
}

/** The backend of the default workspace, which `init` must have taken. */
export async function checkedBackend(cwd: string, files: ConfigFiles): Promise<StateBackend> {
  const block = rootBackend(files);
  const backend = await namedBackend(cwd, files);
  checkBackend(backend, cwd, process.env, block);

  return backend;
}

export interface SelectedState {
  workspace: string;
  backend: StateBackend;
}

/** The workspace this command runs on and its backend, which `init` must have taken. */
export async function selectedState(cwd: string, files: ConfigFiles): Promise<SelectedState> {
  const workspace = currentWorkspace(cwd, process.env);
  return { workspace, backend: await workspaceBackend(await checkedBackend(cwd, files), workspace) };
}

/** The backend of the workspace this command runs on, which `init` must have taken. */
export async function stateFile(cwd: string, files: ConfigFiles): Promise<StateBackend> {
  const { backend } = await selectedState(cwd, files);
  return backend;
}

/** A backend that keeps one state has one lock, whichever workspace is selected. */
const inSelected = (backend: StateBackend, workspace: string) => (workspace === DEFAULT_WORKSPACE ? backend : (backend.workspace?.(workspace) ?? backend));

/**
 * Where a lock of the workspace this command runs on may be, whether its state exists or not: the place the configuration names, then the one
 * `init` took before, undefined where that is the same. A killed `init` may have left a lock at each.
 */
export function lockPlaces(cwd: string, files: ConfigFiles): (() => Promise<StateBackend | undefined>)[] {
  const workspace = currentWorkspace(cwd, process.env);
  let configured: BackendChoice | undefined;

  return [
    async () => {
      const backend = await namedBackend(cwd, files);
      configured = backend.choice;
      return inSelected(backend, workspace);
    },
    async () => {
      const isOther = !isDeepStrictEqual(rememberedChoice(cwd, process.env), configured);
      return isOther ? inSelected(await previousBackend(cwd), workspace) : undefined;
    },
  ];
}

/** Nothing on the default workspace, so a directory that uses none reads as it did. */
export function inWorkspace(workspace: string): string {
  return workspace === DEFAULT_WORKSPACE ? '' : ` in workspace "${workspace}"`;
}
