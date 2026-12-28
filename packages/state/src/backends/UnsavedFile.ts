import { ExpectedError, State } from '@clay/core';
import * as fs from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_WORKSPACE } from '../StateBackend';
import { serializeState } from '../stateFile';
import { UnsavedPlace } from '../Unsaved';
import { replaceSynced, syncDir } from './durable';

/** Read by its owner alone, since a state can hold secrets. */
const OWNER_ONLY = 0o600;

const nameIn = (workspace: string) => `clay.state.json${workspace === DEFAULT_WORKSPACE ? '' : `.${workspace}`}.unsaved`;

/** Names the default workspace too, as another one may be selected. */
const pushWith = (name: string, workspace: string) => `run clay state push ${name} with CLAY_WORKSPACE=${workspace}`;

/** The workspace a file is the unsaved state of, going by its name; undefined for any other file. */
function workspaceOf(file: string): string | undefined {
  const found = /^clay\.state\.json(?:\.(.+))?\.unsaved$/.exec(path.basename(file));
  return found ? (found[1] ?? DEFAULT_WORKSPACE) : undefined;
}

/** Holds, in the working directory, the state of a run its backend did not take, for `state push`. */
export class UnsavedFile implements UnsavedPlace {
  /** Starts as the state file does, so what keeps that one out of version control keeps this one out too. */
  readonly name: string;
  readonly pushWith: string;
  private readonly target: string;

  constructor(
    private readonly workingDir: string,
    private readonly workspace: string
  ) {
    this.name = nameIn(workspace);
    this.pushWith = pushWith(this.name, workspace);
    this.target = path.join(workingDir, this.name);
  }

  async write(state: State): Promise<void> {
    await replaceSynced(this.target, serializeState(state), OWNER_ONLY);
  }

  /** Whether `file`, as named in the working directory, is this one, also by a path through a link. False where either is not there. */
  async isAt(file: string): Promise<boolean> {
    try {
      return (await fs.realpath(path.resolve(this.workingDir, file))) === (await fs.realpath(this.target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

      throw error;
    }
  }

  /** An empty state takes any other, so one of another workspace would be written here, and still be missing there. */
  refuseOther(file: string): void {
    const other = workspaceOf(file);
    if (other === undefined || other === this.workspace) return;

    throw new ExpectedError(`${file} is the unsaved state of workspace "${other}", and this is workspace "${this.workspace}"; ${pushWith(file, other)}`);
  }

  /**
   * For a command that would make again what the file holds, or change the state it is to replace. Called under the lock, since a run that
   * holds it may still save its state and remove the file.
   */
  async refuseIfThere(): Promise<void> {
    try {
      await fs.lstat(this.target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;

      throw error;
    }
    throw new ExpectedError(`${this.name} holds what an earlier run changed and could not save. To put it back, ${this.pushWith}, or remove the file to forget those changes`);
  }

  async remove(): Promise<void> {
    await fs.rm(this.target, { force: true });
    await syncDir(path.dirname(this.target));
  }
}
