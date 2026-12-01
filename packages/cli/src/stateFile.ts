import { ConfigFiles, rootBackend } from '@clay/orchestrator';
import { backendFrom, checkBackend, currentWorkspace, DEFAULT_WORKSPACE, namedWorkspace, StateBackend, workspaceBackend } from '@clay/state';

/** The backend the root configuration names, not held to what `init` took: for `validate`, and for `init` itself. */
export function namedBackend(cwd: string, files: ConfigFiles): StateBackend {
  return backendFrom(rootBackend(files), cwd, process.env);
}

/** The backend of the default workspace, which `init` must have taken. */
export function checkedBackend(cwd: string, files: ConfigFiles): StateBackend {
  const block = rootBackend(files);
  const backend = backendFrom(block, cwd, process.env);
  checkBackend(backend, cwd, process.env, block?.backendType.position);

  return backend;
}

export interface SelectedState {
  workspace: string;
  backend: StateBackend;
}

/** The workspace this command runs on and its backend, which `init` must have taken. */
export async function selectedState(cwd: string, files: ConfigFiles): Promise<SelectedState> {
  const workspace = currentWorkspace(cwd, process.env);
  return { workspace, backend: await workspaceBackend(checkedBackend(cwd, files), workspace) };
}

/** The backend of the workspace this command runs on, which `init` must have taken. */
export async function stateFile(cwd: string, files: ConfigFiles): Promise<StateBackend> {
  const { backend } = await selectedState(cwd, files);
  return backend;
}

/** Where the lock of the workspace this command runs on is, which a run may have left with no state beside it. */
export function lockedBackend(cwd: string, files: ConfigFiles): StateBackend {
  const workspace = currentWorkspace(cwd, process.env);
  const backend = checkedBackend(cwd, files);

  return workspace === DEFAULT_WORKSPACE ? backend : namedWorkspace(backend, workspace);
}

/** Nothing on the default workspace, so a directory that uses none reads as it did. */
export function inWorkspace(workspace: string): string {
  return workspace === DEFAULT_WORKSPACE ? '' : ` in workspace "${workspace}"`;
}
