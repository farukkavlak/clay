import { ConfigFiles, DiskFiles, RecordingFiles } from '@clay/orchestrator';
import { styleText } from 'node:util';

import { describeError } from './describeError';
import { exitWritten } from './exit';

/** What a command runs on; `showWith` sets the files an error is shown against. */
export interface Here {
  readonly cwd: string;
  readonly files: RecordingFiles;
  showWith(files: ConfigFiles): void;
}

/** Runs a command on the configuration in this directory. What fails is printed after `failure` and exits 1; otherwise it exits with the code `work` gives. */
export async function runHere(failure: string, work: (here: Here) => Promise<number>): Promise<void> {
  const cwd = process.cwd();
  const files = new RecordingFiles(new DiskFiles(cwd));
  let shown: ConfigFiles = files;

  let code: number;
  try {
    code = await work({
      cwd,
      files,
      showWith: (given) => {
        shown = given;
      },
    });
  } catch (error) {
    console.error(styleText('red', failure), describeError(error, shown));
    code = 1;
  }
  if (code !== 0) await exitWritten(code);
}
