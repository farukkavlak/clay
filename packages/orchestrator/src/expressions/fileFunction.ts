import path from 'node:path';

import { NotUtf8 } from '@clay/core';
import { AttributePath, types, UNKNOWN } from '@clay/provider';

import { ConfigFiles } from '../config/ConfigFiles';
import { Value, valueOf, withSensitive } from '../values/Value';

type Refuse = (message: string) => never;

/** `./a` and `a` are one file, so a saved plan holds it once. */
const keyOf = (file: string) => (path.isAbsolute(file) ? path.normalize(file) : path.posix.normalize(file));

/** A sensitive path is not named, as an error is shown in full. */
function contentOf(files: ConfigFiles, file: string, named: string, refuse: Refuse): string {
  let content: string | undefined;
  try {
    content = files.read(keyOf(file));
  } catch (error) {
    if (error instanceof NotUtf8) return refuse(`file cannot read ${named}: line ${error.line} is not UTF-8 text`);

    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EISDIR') return refuse(`file cannot read ${named}: it is a directory`);
    if (typeof code === 'string') return refuse(`file cannot read ${named} (${code})`);

    throw error;
  }
  if (content === undefined)
    return refuse(`file cannot read ${named}: there is no such file. It reads files that come with the configuration; read one a resource makes from that resource`);

  return content;
}

/** The text of a file, by its path from the root of the configuration or in full. Marked as the path is: the content alone marks nothing. */
export function fileOf(file: string | typeof UNKNOWN, marks: AttributePath[], refuse: Refuse, files: ConfigFiles): Value {
  if (file === UNKNOWN) return withSensitive(valueOf(types.string, UNKNOWN), marks);

  const named = marks.length > 0 ? 'a sensitive path' : JSON.stringify(file);
  if (file === '~' || file.startsWith('~/'))
    return refuse(`file cannot read ${named}: ~ is a home directory, which differs from one machine to another; give the path from the root of the configuration, or in full`);
  if (file.includes('\0')) return refuse(`file cannot read ${named}: a path holds no NUL character`);

  return withSensitive(valueOf(types.string, contentOf(files, file, named, refuse)), marks);
}
