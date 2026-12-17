import { Command, CommanderError } from 'commander';
import { createRequire } from 'node:module';

import { createApplyCommand } from './commands/apply';
import { createDestroyCommand } from './commands/destroy';
import { createForceUnlockCommand } from './commands/forceUnlock';
import { createInitCommand } from './commands/init';
import { createOutputCommand } from './commands/output';
import { createPlanCommand } from './commands/plan';
import { createStateCommand } from './commands/state';
import { createValidateCommand } from './commands/validate';
import { createWorkspaceCommand } from './commands/workspace';
import { exitWritten } from './exit';
import { onBackgroundError } from './interruptible';
import { printable } from './printable';

// Read from package.json so the version lives in one place.
const { version } = createRequire(__filename)('../package.json') as { version: string };

const program = new Command();

program.name('clay').description('Infrastructure as Code for local resources').version(version);

program.addCommand(createInitCommand());
program.addCommand(createPlanCommand());
program.addCommand(createApplyCommand());
program.addCommand(createDestroyCommand());
program.addCommand(createOutputCommand());
program.addCommand(createValidateCommand());
program.addCommand(createStateCommand());
program.addCommand(createForceUnlockCommand());
program.addCommand(createWorkspaceCommand());

// Commander quotes what was typed and exits on its own, and a command added whole keeps no setting of the program's.
function ourWay(command: Command): void {
  command.configureOutput({ outputError: (text, write) => write(printable(text)) });
  command.exitOverride();
  // Commander ignores a word too many by default, so `clay destroy local_file.a` would destroy everything.
  command.allowExcessArguments(false);
  for (const subcommand of command.commands) ourWay(subcommand);
}

ourWay(program);

// A reader that stops early, as in `clay plan | head`, closes the pipe, and a closed terminal gives EIO; the command goes on without them.
for (const output of [process.stdout, process.stderr])
  output.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE' && error.code !== 'EIO') throw error;
  });

// An unhandled rejection comes here too. Not a listener: one of a package that throws would end the process.
process.setUncaughtExceptionCaptureCallback(onBackgroundError);

/** Exits when the command is done, whatever a package left open. */
async function run(): Promise<void> {
  let code = 0;
  try {
    await program.parseAsync();
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;

    code = error.exitCode;
  }
  await exitWritten(code);
}

// eslint-disable-next-line unicorn/prefer-top-level-await -- this file is compiled to CommonJS, which has none
void run();
