import { randomUUID } from 'node:crypto';
import { Dirent, Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';

import { emptyState, ExpectedError, isWorkspaceName, State, utf8Text, WrittenState } from '@clay/core';

import { LockInfo, lockInfoIn, noLockAt, notTakenAt, otherLockAt, StateLocked } from '../lockInfo';
import { BackendChoice, DEFAULT_WORKSPACE, NamedWorkspace, WORKSPACES_FOLDER } from '../StateBackend';
import { Journal, parseState, serializeState } from '../stateFile';
import { appendSynced, syncDir, writeSynced } from './durable';
import { releasedLock } from './failedLock';
import { noWorkspace, refuseIfGone } from './workspaces';

/** Undefined where nothing is there, or a file stands in the way of the path. */
async function statOf(target: string): Promise<Stats | undefined> {
  try {
    return await fs.stat(target);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;

    throw error;
  }
}

/** False where something is there already. A link fails on a target that exists, and the file it links is already full. */
async function createFilled(target: string, content: string, linked: () => void = () => {}): Promise<boolean> {
  const filling = `${target}.${randomUUID()}`;
  try {
    await writeSynced(filling, content);
    await fs.link(filling, target);
    linked();
    await syncDir(path.dirname(target));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;

    throw error;
  } finally {
    await fs.rm(filling, { force: true });
  }
}

const workspacesOf = (defaultPath: string) => path.join(path.dirname(defaultPath), WORKSPACES_FOLDER);

/** Next to the default state, so they stay in the folder a `path` setting chooses. */
function workspacePath(defaultPath: string, workspace: string): string {
  if (workspace === DEFAULT_WORKSPACE) return defaultPath;

  return path.join(workspacesOf(defaultPath), workspace, path.basename(defaultPath));
}

/** An empty folder left is no workspace, so one that cannot be removed, for whatever reason, fails no run. */
async function removeIfEmpty(folder: string): Promise<void> {
  try {
    await fs.rmdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).syscall !== 'rmdir') throw error;
  }
}

/** How often a folder another run clears is made again before a lock is refused. */
const FOLDER_TRIES = 10;

/** Nothing where the folder of workspaces is missing, or a file stands in its place. */
async function entriesOf(folder: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];

    throw error;
  }
}

export class LocalBackend implements NamedWorkspace {
  readonly choice: BackendChoice;
  private readonly workingDir: string;
  private readonly defaultPath: string;
  private readonly filePath: string;
  private readonly lockFilePath: string;
  private readonly journalPath: string;
  readonly workspaceName: string;
  private backedUp = false;
  private journalNamed = false;
  /** Set by `prepare`, as `workspace new` makes the workspace whose lock it then takes. */
  private making = false;

  constructor(workingDir: string, filename: string = 'clay.state.json', workspace: string = DEFAULT_WORKSPACE) {
    const defaultPath = path.resolve(workingDir, filename);
    this.workingDir = workingDir;
    this.defaultPath = defaultPath;
    this.workspaceName = workspace;
    this.filePath = workspacePath(defaultPath, workspace);
    this.lockFilePath = `${this.filePath}.lock`;
    this.journalPath = `${this.filePath}.journal`;
    const where = path.relative(workingDir, defaultPath);
    this.choice = { type: 'local', where, settings: { path: where } };
  }

  workspace(name: string): LocalBackend {
    return new LocalBackend(this.workingDir, this.choice.where, name);
  }

  /** A folder that holds no state of the default's file name is not a workspace, so a stopped `workspace new` leaves none. */
  async listWorkspaces(): Promise<string[]> {
    const named: string[] = [];
    for (const entry of await entriesOf(workspacesOf(this.defaultPath))) if (await this.isWorkspace(entry)) named.push(entry.name);

    return [DEFAULT_WORKSPACE, ...named.sort()];
  }

  private async isWorkspace(entry: Dirent): Promise<boolean> {
    if (!entry.isDirectory() || entry.name === DEFAULT_WORKSPACE || !isWorkspaceName(entry.name)) return false;

    return this.workspace(entry.name).exists();
  }

  async prepare(): Promise<void> {
    if (this.filePath !== this.defaultPath) this.making = true;
  }

  private get backupJournalPath(): string {
    return `${this.filePath}.bak.journal`;
  }

  /** The folder of a named workspace is Clay's own, unlike the one a `path` setting names. */
  private async makeFolder(): Promise<void> {
    const folder = path.dirname(this.filePath);
    const made = await fs.mkdir(folder, { recursive: true });
    if (made === undefined) return;

    // Each folder made is named in the one that holds it.
    await syncDir(path.dirname(made));
    if (made !== folder) await syncDir(path.dirname(folder));
  }

  /** The journal goes first, so a stopped removal never leaves lines a new state of this workspace would read. */
  async remove(): Promise<void> {
    if (this.filePath === this.defaultPath) throw new ExpectedError('The state of the default workspace is not removed');

    for (const file of [this.journalPath, this.backupJournalPath, `${this.filePath}.bak`, this.filePath]) await fs.rm(file, { force: true });
    await syncDir(path.dirname(this.filePath));
  }

  /** Called with the lock let go, so a folder that held only a lock does not outlive it. The one of the default state is not Clay's. */
  private async clearFolders(): Promise<void> {
    if (this.filePath === this.defaultPath) return;

    const folder = path.dirname(this.filePath);
    await removeIfEmpty(folder);
    await removeIfEmpty(path.dirname(folder));
  }

  get location(): string {
    return this.filePath;
  }

  async check(): Promise<void> {
    const file = await statOf(this.filePath);
    if (file?.isDirectory()) throw new ExpectedError(`${this.filePath} is a directory, and the state is a file`);

    const parent = path.dirname(this.filePath);
    const holder = await statOf(parent);
    if (!holder?.isDirectory()) throw new ExpectedError(`${parent} is not a directory, so the state cannot be kept in it; Clay makes none`);
  }

  /** Only ENOENT means missing; any other error is thrown. */
  async exists(): Promise<boolean> {
    try {
      await fs.access(this.filePath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

      throw error;
    }
  }

  /** A journal counts: a state moved without it would lose what a stopped run recorded. */
  async holdsAnything(): Promise<boolean> {
    return (await this.exists()) || (await statOf(this.journalPath)) !== undefined;
  }

  async read(): Promise<State> {
    try {
      const content = await fs.readFile(this.filePath);
      return parseState(utf8Text(content, this.filePath), this.filePath, await this.readJournal());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (this.mustExist) throw this.missing();

      return emptyState();
    }
  }

  async write(state: WrittenState): Promise<void> {
    if (!this.backedUp) await this.backUp();

    // Rename is atomic, so a run killed mid-write leaves the old state whole.
    const tmpPath = `${this.filePath}.tmp`;
    await writeSynced(tmpPath, serializeState(state));
    await fs.rename(tmpPath, this.filePath);
    // A journal removed before the rename is on disk would leave the old state without what the run recorded.
    await syncDir(path.dirname(this.filePath));
    // Its lines are in the state now; a run stopped before this point leaves lines of an older serial, which are skipped.
    await fs.rm(this.journalPath, { force: true });
    this.journalNamed = false;
  }

  /** With what a stopped run left in the journal. */
  private async copyBefore(): Promise<void> {
    const journal = await this.readJournal();
    const content = await fs.readFile(this.filePath);
    const joined = journal && this.joined(content, journal);
    // The journal of an older backup does not follow this one.
    await fs.rm(this.backupJournalPath, { force: true });
    if (journal && joined === undefined) await writeSynced(this.backupJournalPath, journal.content);
    // The names are flushed with the directory once the state is renamed.
    await writeSynced(`${this.filePath}.bak`, joined ?? content);
  }

  /** Undefined where the two are longer together than one text can be; they are then backed up apart. */
  private joined(content: Uint8Array, journal: Journal): string | undefined {
    const state = parseState(utf8Text(content, this.filePath), this.filePath, journal);
    try {
      return serializeState(state);
    } catch (error) {
      if (error instanceof RangeError && error.message === 'Invalid string length') return undefined;

      throw error;
    }
  }

  async append(lines: readonly string[]): Promise<void> {
    await appendSynced(this.journalPath, lines);
    if (this.journalNamed) return;

    // The first line makes the journal, whose name is the directory's; the next ones only grow it.
    await syncDir(path.dirname(this.journalPath));
    this.journalNamed = true;
  }

  private async readJournal(): Promise<Journal | undefined> {
    try {
      return { content: await fs.readFile(this.journalPath), source: this.journalPath };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;

      throw error;
    }
  }

  /** Once per lock, so the backup is the state from before the run. */
  private async backUp(): Promise<void> {
    try {
      await this.copyBefore();
    } catch (error) {
      // No state file yet means nothing to back up; any other failure would leave no backup.
      const { code } = error as NodeJS.ErrnoException;
      if (code === undefined) throw error;
      if (code !== 'ENOENT') throw new ExpectedError(`Could not back up ${this.filePath} to ${this.filePath}.bak (${code}); the state was not written`, { cause: error });
    }

    this.backedUp = true;
  }

  async writeIfAbsent(state: WrittenState): Promise<boolean> {
    return createFilled(this.filePath, serializeState(state));
  }

  /** A named workspace deleted while this run waited is refused, so the run never writes it back. */
  async lock(info: LockInfo): Promise<void> {
    try {
      await this.take(info);
    } catch (error) {
      // The run that holds it may have let go while this one's file stood in the folder.
      await this.clearFolders();
      throw error;
    }
  }

  private async take(info: LockInfo): Promise<void> {
    const taken = await this.created(info);
    if (!taken) throw new StateLocked(await this.holder(), `remove ${this.lockFilePath}`, this.workspaceName);

    this.backedUp = false;
    if (this.mustExist) await refuseIfGone(this, info.id, this.workspaceName, () => this.missing());
  }

  /** The lock may be in place though what came after it failed. */
  private async created(info: LockInfo): Promise<boolean> {
    let inPlace = false;
    const linked = () => {
      inPlace = true;
    };
    try {
      return this.making ? await this.lockCreatedInFolder(info, linked) : await this.lockCreated(info, linked);
    } catch (error) {
      if (!inPlace) throw error;

      throw await releasedLock(error, (other) => this.release(info.id, other), this.lockFilePath, info.id, this.workspaceName);
    }
  }

  /** A named workspace has a state, but where `workspace new` is making it; the default one runs without. */
  private get mustExist(): boolean {
    return this.filePath !== this.defaultPath && !this.making;
  }

  private missing(): Error {
    return new ExpectedError(noWorkspace(this.workspaceName));
  }

  private async lockCreated(info: LockInfo, linked: () => void): Promise<boolean> {
    try {
      return await createFilled(this.lockFilePath, JSON.stringify(info), linked);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && this.mustExist) throw this.missing();

      throw error;
    }
  }

  /** Another run that releases the same lock may clear the folder before this one's file is in it. */
  private async lockCreatedInFolder(info: LockInfo, linked: () => void): Promise<boolean> {
    for (let tries = 1; ; tries += 1)
      try {
        await this.makeFolder();
        return await this.lockCreated(info, linked);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || tries === FOLDER_TRIES) throw error;
      }
  }

  /** A run that has just unlocked leaves no lock file. */
  private async holder(): Promise<LockInfo | undefined> {
    const found = await this.lockFound();
    return found?.holder;
  }

  /** Undefined where no lock is there. */
  private async lockFound(): Promise<{ holder: LockInfo | undefined } | undefined> {
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(this.lockFilePath);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT') return undefined;
      if (code === undefined) throw error;

      throw new ExpectedError(`The lock ${this.lockFilePath} cannot be read (${code})`, { cause: error });
    }

    return { holder: lockInfoIn(bytes) };
  }

  /** A lock already gone is released. One with another id is another run's, taken once this run's was removed. */
  async unlock(id: string): Promise<void> {
    await this.release(id, () => notTakenAt(this.lockFilePath));
    await this.clearFolders();
  }

  async forceUnlock(id: string): Promise<void> {
    const found = await this.release(id, (holder) => otherLockAt(this.lockFilePath, holder, id));
    if (!found) throw noLockAt(this.lockFilePath);

    await this.clearFolders();
  }

  /** False where no lock was there to release. */
  private async release(id: string, other: (holder: LockInfo | undefined) => Error): Promise<boolean> {
    const found = await this.lockFound();
    if (found === undefined) return false;

    const { holder } = found;
    if (holder?.id !== id) throw other(holder);

    try {
      await fs.unlink(this.lockFilePath);
      // A removal lost to a power loss would stop the next run on a lock no run holds.
      await syncDir(path.dirname(this.lockFilePath));
    } catch (error) {
      // The lock is gone, or the folder of a workspace that another run cleared with no lock in it.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return true;
  }
}
