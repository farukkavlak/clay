import { ExpectedError } from '@clay/core';

/** Node's own, once `process.exit` is refused. */
let own: typeof process.exit | undefined;

/** As they are before any code of a package runs, which may replace them. */
const outputs = [process.stdout, process.stderr].map((output) => output.write.bind(output));

/** How Clay exits; code from a package that calls `process.exit` would leave the lock and what runs. */
export function exit(code: number): never {
  if (own === undefined) return process.exit(code);

  try {
    return own.call(process, code);
  } finally {
    // Reached where an `exit` listener of a package threw. Node calls none the second time.
    own.call(process, code);
  }
}

/** How a command that is done exits: `process.exit` drops what a pipe has not taken yet. */
export async function exitWritten(code: number): Promise<never> {
  // The callback gets an error where the reader is gone, and is called all the same.
  const written = outputs.map(
    (write) =>
      new Promise((resolve) => {
        write('', resolve);
      })
  );
  await Promise.all(written);
  return exit(code);
}

/** Before any code of a package runs, as it may keep the `process.exit` it finds then. */
export function refuseExit(): void {
  if (own !== undefined) return;

  own = process.exit;
  process.exit = () => {
    throw new ExpectedError('process.exit was called, and a package cannot end a command');
  };
}
