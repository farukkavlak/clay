import { ExpectedError, utf8Text } from '@clay/core';
import { BackendBlock, ModuleFile, NamedPackage, parseModule } from '@clay/parser';
import * as fs from 'node:fs';
import path from 'node:path';

/** Files are named by path from the root configuration, with forward slashes, or in full. */
export interface ConfigFiles {
  /** Undefined when the file does not exist. */
  read(file: string): string | undefined;
  /** The names of what `dir` holds, other than directories; none when it is not a directory. */
  list(dir: string): string[];
}

/** A link counts as what it points to. One that cannot be followed is listed, so reading it says why. */
function isDirectory(entry: fs.Dirent, dir: string): boolean {
  if (!entry.isSymbolicLink()) return entry.isDirectory();

  try {
    return fs.statSync(path.join(dir, entry.name)).isDirectory();
  } catch (error) {
    if (typeof (error as NodeJS.ErrnoException).code === 'string') return false;

    throw error;
  }
}

/** A directory's configuration, in the order a module reads it. A hidden file is an editor's or a tool's, not the configuration. */
export function moduleFiles(files: ConfigFiles, dir: string): ModuleFile[] {
  const names = files
    .list(dir)
    .filter((name) => name.endsWith('.clay') && !name.startsWith('.'))
    .sort();

  return names.map((name) => {
    const file = path.posix.join(dir, name);
    const content = files.read(file);
    if (content === undefined) throw new ExpectedError(`${file} is listed but not found`);

    return { file, content };
  });
}

/** Asked before anything else is built, since the engine runs on the state it names. */
export function rootBackend(files: ConfigFiles): BackendBlock | undefined {
  return parseModule(moduleFiles(files, '.')).find((statement) => statement.type === 'Backend');
}

/** Asked before anything else is built, since the packages say which types there are. */
export function rootPackages(files: ConfigFiles): NamedPackage[] {
  return parseModule(moduleFiles(files, '.')).find((statement) => statement.type === 'Providers')?.packages ?? [];
}

export class DiskFiles implements ConfigFiles {
  constructor(private readonly rootDir: string) {}

  read(file: string): string | undefined {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(path.resolve(this.rootDir, file));
    } catch (error) {
      // Only ENOENT means missing; any other error is thrown.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;

      throw error;
    }

    return utf8Text(bytes, file);
  }

  list(dir: string): string[] {
    const full = path.resolve(this.rootDir, dir);
    try {
      return fs
        .readdirSync(full, { withFileTypes: true })
        .filter((entry) => !isDirectory(entry, full))
        .map((entry) => entry.name);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];

      throw error;
    }
  }
}

export class InMemoryFiles implements ConfigFiles {
  constructor(private readonly files: Record<string, string>) {}

  read(file: string): string | undefined {
    return Object.hasOwn(this.files, file) ? this.files[file] : undefined;
  }

  list(dir: string): string[] {
    return Object.keys(this.files)
      .filter((file) => path.posix.dirname(file) === dir)
      .map((file) => path.posix.basename(file));
  }
}

/** What a plan read, and the disk for a file it did not, as `file()` with a path known only at apply reads. Listings are the plan's alone. */
export class PlannedFiles implements ConfigFiles {
  private readonly planned: InMemoryFiles;

  constructor(
    files: Record<string, string>,
    private readonly disk: ConfigFiles
  ) {
    this.planned = new InMemoryFiles(files);
  }

  read(file: string): string | undefined {
    return this.planned.read(file) ?? this.disk.read(file);
  }

  list(dir: string): string[] {
    return this.planned.list(dir);
  }
}

/** Reads each file and lists each directory once, so a run and its errors see one version; a saved plan carries the files, and its listings follow from them. */
export class RecordingFiles implements ConfigFiles {
  private readonly files = new Map<string, string>();
  private readonly listings = new Map<string, string[]>();

  constructor(private readonly source: ConfigFiles) {}

  read(file: string): string | undefined {
    if (this.files.has(file)) return this.files.get(file);

    const content = this.source.read(file);
    if (content !== undefined) this.files.set(file, content);

    return content;
  }

  list(dir: string): string[] {
    const listing = this.listings.get(dir) ?? this.source.list(dir);
    this.listings.set(dir, listing);

    return [...listing];
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.files);
  }
}
