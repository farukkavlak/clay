import { ConfigFiles, DiskFiles, RecordingFiles } from '@clay/orchestrator';
import { LockNotHere, StateBackend } from '@clay/state';
import { Command } from 'commander';
import { styleText } from 'node:util';

import { exitWritten } from '../exit';
import { describeError } from '../describeError';
import { printable } from '../printable';
import { lockPlaces } from '../stateFile';

interface Looked {
  readonly released?: StateBackend;
  /** Why each place looked at before did not release it. */
  readonly failures: readonly unknown[];
}

async function releaseAt(places: readonly (() => Promise<StateBackend | undefined>)[], id: string): Promise<Looked> {
  const failures: unknown[] = [];
  for (const place of places)
    try {
      const backend = await place();
      await backend?.forceUnlock(id);
      if (backend) return { released: backend, failures };
    } catch (error) {
      // A place that fails must not hide the lock at the next.
      failures.push(error);
    }

  return { failures };
}

function report({ released, failures }: Looked, id: string, files: ConfigFiles): number {
  // The same place reached with other settings fails with the same message.
  const told = (errors: readonly unknown[]) => [...new Set(errors.map((error) => describeError(error, files)))].join('\n\n');
  if (released === undefined) {
    console.error(styleText('red', 'Error releasing the lock:'), told(failures));
    return 1;
  }

  console.log(styleText('green', printable(`Released lock ${id} on ${released.location}`)));
  const broken = failures.filter((error) => !(error instanceof LockNotHere));
  if (broken.length === 0) return 0;

  console.error(styleText('red', 'Looking for it where the configuration keeps the state failed:'), told(broken));
  return 1;
}

export function createForceUnlockCommand(): Command {
  return new Command('force-unlock')
    .description('Release the lock a run that is gone left behind')
    .argument('<id>', 'The lock id the locked state names')
    .action(async (id: string) => {
      const files = new RecordingFiles(new DiskFiles(process.cwd()));

      let code: number;
      try {
        code = report(await releaseAt(lockPlaces(process.cwd(), files), id), id, files);
      } catch (error) {
        console.error(styleText('red', 'Error releasing the lock:'), describeError(error, files));
        code = 1;
      }
      if (code !== 0) await exitWritten(code);
    });
}
