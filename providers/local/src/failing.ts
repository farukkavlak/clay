import type { ProviderKit } from '@clay/provider';

/** What the system says of a file or a process: a code, the call and a path. */
export const isSystemError = (error: unknown): error is NodeJS.ErrnoException => error instanceof Error && 'syscall' in error;

/** Does `work`, where a system error may quote the settings in `quotes` and no other. */
export async function quoting<T>({ Refusal }: Pick<ProviderKit, 'Refusal'>, quotes: readonly string[], work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isSystemError(error)) throw new Refusal(error.message, { quotes, cause: error });

    throw error;
  }
}

/** How a command that failed ended. */
export const endedBy = (code: number | null, signal: NodeJS.Signals | null) => (signal ? `the command was stopped by ${signal}` : `the command exited with ${code}`);
