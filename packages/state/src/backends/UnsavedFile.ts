import { State } from '@clay/core';
import * as fs from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_WORKSPACE } from '../StateBackend';
import { serializeState } from '../stateFile';
import { UnsavedPlace } from '../Unsaved';
import { replaceSynced, syncDir } from './durable';

/** Read by its owner alone, since a state can hold secrets. */
const OWNER_ONLY = 0o600;

/** Holds, in the working directory, the state of a run its backend did not take, for `state push`. */
export class UnsavedFile implements UnsavedPlace {
  /** Starts as the state file does, so what keeps that one out of version control keeps this one out too. */
  readonly name: string;
  private readonly target: string;

  constructor(workingDir: string, workspace: string) {
    this.name = `clay.state.json${workspace === DEFAULT_WORKSPACE ? '' : `.${workspace}`}.unsaved`;
    this.target = path.join(workingDir, this.name);
  }

  async write(state: State): Promise<void> {
    await replaceSynced(this.target, serializeState(state), OWNER_ONLY);
  }

  async remove(): Promise<void> {
    await fs.rm(this.target, { force: true });
    await syncDir(path.dirname(this.target));
  }
}
