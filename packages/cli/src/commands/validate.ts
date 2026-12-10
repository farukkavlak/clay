import { ConfigFiles } from '@clay/orchestrator';
import { StateManager } from '@clay/state';
import { Command } from 'commander';
import { styleText } from 'node:util';

import { newOrchestrator } from '../engine';
import { loadPackages } from '../providerPackages';
import { runHere } from '../runHere';
import { namedBackend } from '../stateFile';
import { unlessStuck } from '../unlessStuck';

async function executeValidate(cwd: string, files: ConfigFiles): Promise<void> {
  const orchestrator = newOrchestrator(files, new StateManager(await namedBackend(cwd, files)), undefined, await loadPackages(cwd, files), { root: cwd });
  await unlessStuck(() => orchestrator.validate());
}

export function createValidateCommand(): Command {
  return new Command('validate').description('Check the configuration without touching state').action(() =>
    runHere('Validation failed:', async ({ cwd, files }) => {
      await executeValidate(cwd, files);
      console.log(styleText('green', 'Configuration is valid.'));
      return 0;
    })
  );
}
