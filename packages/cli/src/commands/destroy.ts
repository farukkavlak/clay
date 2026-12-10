import { Command } from 'commander';

import { lockTimeoutOption } from '../lockTimeoutOption';
import { parallelismOption } from '../parallelismOption';
import { refreshOption } from '../refreshOption';
import { givenFiles } from '../givenFiles';
import { runHere } from '../runHere';
import { givenInputs, varOptions } from '../varOptions';
import { applyFromDisk } from './apply';

export function createDestroyCommand() {
  const [varOption, varFileOption] = varOptions();
  return new Command('destroy')
    .description('Destroy every object in state')
    .option('-y, --yes', 'Approve changes automatically')
    .addOption(refreshOption())
    .addOption(parallelismOption())
    .addOption(lockTimeoutOption())
    .addOption(varOption)
    .addOption(varFileOption)
    .action((options) =>
      runHere('Destroy failed:', async ({ cwd, files, showWith }) => {
        // A provider block may read a variable, which then needs a value.
        const variables = await givenInputs(cwd, options);
        showWith(givenFiles(files, variables));
        return applyFromDisk(cwd, files, {
          yes: options.yes ?? false,
          refresh: options.refresh ?? true,
          destroy: true,
          parallelism: options.parallelism,
          lockTimeout: options.lockTimeout,
          variables,
        });
      })
    );
}
