import { ConfigFiles, DiskFiles, RecordingFiles } from '@clay/orchestrator';
import { StateManager } from '@clay/state';
import { Command } from 'commander';
import { styleText } from 'node:util';

import { exitWritten } from '../exit';
import { newOrchestrator } from '../engine';
import { describeError } from '../describeError';
import { loadPackages } from '../providerPackages';
import { namedBackend } from '../stateFile';
import { unlessStuck } from '../unlessStuck';

async function executeValidate(cwd: string, files: ConfigFiles): Promise<void> {
  const orchestrator = newOrchestrator(files, new StateManager(await namedBackend(cwd, files)), undefined, await loadPackages(cwd, files), { root: cwd });
  await unlessStuck(() => orchestrator.validate());
}

export function createValidateCommand(): Command {
  return new Command('validate').description('Check the configuration without touching state').action(async () => {
    const cwd = process.cwd();
    const files = new RecordingFiles(new DiskFiles(cwd));

    try {
      await executeValidate(cwd, files);
      console.log(styleText('green', 'Configuration is valid.'));
    } catch (error: unknown) {
      console.error(styleText('red', 'Validation failed:'), describeError(error, files));
      await exitWritten(1);
    }
  });
}
