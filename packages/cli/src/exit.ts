/** Node's own, once `process.exit` is refused. */
let own: typeof process.exit | undefined;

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

/** Before any code of a package runs, as it may keep the `process.exit` it finds then. */
export function refuseExit(): void {
  if (own !== undefined) return;

  own = process.exit;
  process.exit = () => {
    throw new Error('process.exit was called, and a package cannot end a command');
  };
}
