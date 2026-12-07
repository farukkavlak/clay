import type { CreateRequest, Identity, PlannedChange, PlanRequest, ProviderKit, ResourceHandler, Schema, UpdateRequest } from '@clay/provider';
import fs from 'node:fs/promises';
import path from 'node:path';

import { idOf } from './idOf';

/** Not there: the path does not exist, or runs through a file. */
function missing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** One case for names a file system that ignores case takes for one: `ß` and `SS` to `ss`. Unicode folds `ı` only in Turkish. */
function folded(name: string): string {
  const once = [...name].map((char) => (char === 'ı' ? char : char.toUpperCase().toLowerCase())).join('');

  return once === name ? name : folded(once);
}

/** A link's name as its directory spells it; on a file system that ignores case, `L.txt` for `l.txt`. */
async function linkIn(dir: string, written: string, link: { dev: number; ino: number }): Promise<string> {
  const names = await fs.readdir(dir);
  const alike = names.filter((name) => folded(name) === folded(written));
  const entries = await Promise.all(alike.map(async (name) => ({ name, ...(await fs.lstat(path.join(dir, name))) })));
  const found = entries.find(({ dev, ino }) => dev === link.dev && ino === link.ino);

  return found?.name ?? written;
}

const flipped = (name: string) => [...name].map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase())).join('');

/** Whether the name in another case finds the same entry. */
async function foundInAnyCase(dir: string, name: string): Promise<boolean> {
  try {
    const [entry, other] = await Promise.all([fs.lstat(path.join(dir, name)), fs.lstat(path.join(dir, flipped(name)))]);
    return entry.dev === other.dev && entry.ino === other.ino;
  } catch (error) {
    if (!missing(error)) throw error;

    return false;
  }
}

/** A name that turns into another case and back, which `ı` to `I` does not. */
const hasCase = (name: string) => flipped(name) !== name && flipped(flipped(name)) === name;

/** Whether a directory ignores case. */
type CaseOf = (dir: string) => Promise<boolean>;

/**
 * Whether a directory ignores case, asked of an entry whose name has case. With none, or a directory that is not there or cannot
 * be listed, it has no answer of its own.
 */
async function ownCase(dir: string): Promise<boolean | undefined> {
  try {
    for await (const { name } of await fs.opendir(dir)) if (hasCase(name)) return await foundInAnyCase(dir, name);
  } catch (error) {
    if (!missing(error) && !['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }

  return undefined;
}

/**
 * Whether a directory, or the nearest one above it with an answer of its own, ignores case; with none up to the root, case counts.
 * Only a directory's own answer is kept, since one made, filled or opened later may answer apart from the one above.
 */
function askedOnce(): CaseOf {
  const asked = new Map<string, Promise<boolean | undefined>>();
  const ownOf = (dir: string) => {
    const known = asked.get(dir);
    if (known) return known;
    const answer = ownCase(dir);
    asked.set(dir, answer);
    answer.then((own) => own === undefined && asked.delete(dir)).catch(() => asked.delete(dir));
    return answer;
  };
  const caseOf: CaseOf = async (dir) => {
    const own = await ownOf(dir);
    if (own !== undefined) return own;
    const parent = path.dirname(dir);

    return parent !== dir && (await caseOf(parent));
  };

  return caseOf;
}

/**
 * The file an absolute path names, as the disk names it: links followed, in the case each part has. A part not made yet is kept as
 * written. A link at the `end` is itself, since a delete removes the link and not what it points to.
 */
async function onDisk(absolute: string, end = true): Promise<string> {
  const parent = path.dirname(absolute);

  try {
    const entry = end ? await fs.lstat(absolute) : undefined;
    if (!entry?.isSymbolicLink()) return await fs.realpath(absolute);

    const dir = await onDisk(parent, false);
    return path.join(dir, await linkIn(dir, path.basename(absolute), entry));
  } catch (error) {
    if (!missing(error)) throw error;

    return parent === absolute ? absolute : path.join(await onDisk(parent, false), path.basename(absolute));
  }
}

/** A path as the disk names it, each part in one case where its directory ignores case, so making the file leaves it the same. */
async function inOneCase(file: string, caseOf: CaseOf): Promise<string> {
  const parent = path.dirname(file);
  if (parent === file) return file;
  const name = path.basename(file);

  return path.join(await inOneCase(parent, caseOf), (await caseOf(parent)) ? folded(name) : name);
}

/** The same text for two paths that name one file. */
type KeyOf = (file: string) => Promise<string>;

/** A path that names the file the id already is, as `./a.txt` for `a.txt` or a link to it, is written in place. */
async function keepingTheFile(change: PlannedChange, prior: Record<string, unknown> | null, keyOf: KeyOf): Promise<PlannedChange> {
  const file = change.after.path;
  if (typeof file !== 'string' || typeof prior?.id !== 'string' || (await keyOf(file)) !== (await keyOf(prior.id))) return change;

  return { ...change, replace: change.replace.filter(([name]) => name !== 'path') };
}

export class LocalFileResource implements ResourceHandler {
  private readonly caseOf = askedOnce();

  constructor(
    private readonly kit: ProviderKit,
    private readonly root: string
  ) {}

  private at(file: string): string {
    return path.resolve(this.root, file);
  }

  private readonly keyOf: KeyOf = async (file) => await inOneCase(await onDisk(this.at(file)), this.caseOf);

  async getSchema(): Promise<Schema> {
    const { types } = this.kit;

    return {
      id: { type: types.string, computed: true, kept: true, sensitiveWith: ['path'] },
      path: { type: types.string, required: true, forceNew: true },
      content: { type: types.string, required: true, forceNew: false },
    };
  }

  async validate(inputs: Record<string, unknown>): Promise<void> {
    if (inputs.path === '') throw new Error('local_file "path" must not be empty');
  }

  // The id is the path as written, so a copy of the project, with its state, names its own file.
  async plan(request: PlanRequest): Promise<PlannedChange> {
    const change = await keepingTheFile(this.kit.planFromSchema(await this.getSchema(), request), request.prior, this.keyOf);
    const file = this.kit.own(request.config, 'path');
    if (typeof file !== 'string' || !this.kit.isUnknown(change.after.id)) return change;

    return { ...change, after: { ...change.after, id: file } };
  }

  async read(prior: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      return { ...prior, content: await fs.readFile(this.at(idOf(prior)), 'utf8') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;

      throw error;
    }
  }

  async create({ planned }: CreateRequest): Promise<Record<string, unknown>> {
    const filePath = planned.path as string;
    const file = this.at(filePath);

    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, planned.content as string, 'utf8');

    return { ...planned, id: filePath };
  }

  async update({ prior, planned }: UpdateRequest): Promise<Record<string, unknown>> {
    await fs.writeFile(this.at(idOf(prior)), planned.content as string, 'utf8');

    return planned;
  }

  async delete(prior: Record<string, unknown>): Promise<void> {
    // A file already removed by hand counts as deleted.
    await fs.unlink(this.at(idOf(prior))).catch((error: { code?: string }) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async importResource(id: string): Promise<Record<string, unknown> | null> {
    const file = this.at(id);
    const entry = await fs.stat(file).catch((error: unknown) => {
      if (missing(error)) return null;

      throw error;
    });
    if (entry === null) return null;
    if (!entry.isFile()) throw new Error(`${file} is not a file`);

    return { id, path: id };
  }

  // The id once there is one, since a delete removes that; before it, the path a create writes.
  async identify(values: Record<string, unknown>): Promise<Identity | undefined> {
    const file = typeof values.id === 'string' ? values.id : values.path;
    if (typeof file !== 'string') return undefined;
    const name = await onDisk(this.at(file));

    return { key: `file ${await inOneCase(name, this.caseOf)}`, name: `the file ${name}` };
  }
}
