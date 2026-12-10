import { jsonText, Output, SENSITIVE } from '@clay/core';
import { StateManager } from '@clay/state';
import { Command } from 'commander';
import { styleText } from 'node:util';

import { printable } from '../printable';
import { runHere } from '../runHere';
import { stateFile } from '../stateFile';

/** JSON includes each type, so a script can tell a set from a list. */
function displayOutputs(outputs: Record<string, Output>, json: boolean): void {
  if (json) {
    console.log(jsonText(outputs, 2));
    return;
  }

  if (Object.keys(outputs).length === 0) console.log(styleText('yellow', 'No outputs found in state.'));
  else {
    console.log(styleText('bold', '\nOutputs:\n'));
    for (const [key, { value, sensitive }] of Object.entries(outputs)) console.log(`${styleText('cyan', key)} = ${styleText('green', sensitive ? SENSITIVE : jsonText(value))}`);

    console.log();
  }
}

export function createOutputCommand(): Command {
  const command = new Command('output');

  command
    .description('Show output values from the current state')
    .option('--json', 'Output in JSON format')
    .action((options) =>
      runHere('Error reading outputs:', async ({ cwd, files }) => {
        const backend = await stateFile(cwd, files);
        if (!(await backend.exists())) {
          if (options.json) displayOutputs({}, true);
          else console.log(styleText('yellow', `No state found at ${printable(backend.location)}`));
          return 0;
        }

        const state = await new StateManager(backend).read();

        displayOutputs(state.outputs ?? {}, options.json);
        return 0;
      })
    );

  return command;
}
