import { ExpectedError, utf8Text } from '@clay/core';
import { InvalidArgumentError } from 'commander';
import fs from 'node:fs/promises';
import path from 'node:path';

/** An empty name, as an unset shell variable gives, is refused: read as no file, it would run something else than was asked. */
export function fileName(what: string): (value: string) => string {
  return (value) => {
    if (value === '') throw new InvalidArgumentError(`${what} is a file name, not empty`);

    return value;
  };
}

/** The text of a file named on the command line. */
export async function readNamed(cwd: string, file: string): Promise<string> {
  try {
    return utf8Text(await fs.readFile(path.resolve(cwd, file)), file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

    throw new ExpectedError(`${file} not found`, { cause: error });
  }
}
