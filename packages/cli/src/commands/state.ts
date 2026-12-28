import { Address, ExpectedError, inAddressOrder, Marks, Resource, State } from '@clay/core';
import { ConfigFiles } from '@clay/orchestrator';
import { forgetDependencies, isToWrite, moveResource, parseState, serializeState, StateBackend, StateManager } from '@clay/state';
import { Argument, Command } from 'commander';
import { styleText } from 'node:util';

import { fileName, readNamed } from '../fileName';
import { stoppedAtOnce } from '../interruptible';
import { lockTimeoutOption, lockWait } from '../lockTimeoutOption';
import { attributeName, printable } from '../printable';
import { releasedAfter } from '../released';
import { runHere } from '../runHere';
import { show } from '../showPlan';
import { stateFile } from '../stateFile';

/** A resource's attributes as `state show` prints them, a sensitive part hidden. */
function printAttributes(resourceType: string, name: string, attributes: Record<string, unknown>, sensitive: Resource['sensitive']): void {
  console.log(`resource "${resourceType}" "${name}" {`);
  const marks = Marks.of(sensitive ?? []);
  for (const [key, value] of Object.entries(attributes)) console.log(`  ${attributeName(key)} = ${show(value, marks.under(key))}`);

  console.log('}');
}

/** What a replace left behind goes with the resource, and nothing is left to destroy it. */
function forgetDeposed(state: State, key: string): void {
  if (!state.deposed) return;

  delete state.deposed[key];
  if (Object.keys(state.deposed).length === 0) delete state.deposed;
}

async function getStateManager(cwd: string, files: ConfigFiles, lockTimeout?: number): Promise<StateManager> {
  return new StateManager(await stateFile(cwd, files), lockWait(lockTimeout));
}

/** What stops the command until the state is read makes it exit at once; from there on, the change and the release are let finish. */
async function underLock(manager: StateManager, operation: string, change: (state: State) => Promise<number>): Promise<number> {
  return releasedAfter(manager, async () => {
    const state = await stoppedAtOnce([manager], async () => {
      await manager.lock(operation);
      return manager.read();
    });
    return change(state);
  });
}

async function reportEmpty(backend: StateBackend): Promise<void> {
  const start = (await backend.exists()) ? 'No resources in' : 'No state found at';

  console.log(styleText('yellow', printable(`${start} ${backend.location}`)));
}

/** Own keys only, so `toString` is not a resource. */
function findResource(state: State, address: string): Resource | undefined {
  const key = Address.parse(address).toString();

  return Object.hasOwn(state.resources, key) ? state.resources[key] : undefined;
}

/** A move may not change the type, which decides the provider. */
function checkedMove(state: State, source: string, destination: string): void {
  const from = Address.parse(source);
  const to = Address.parse(destination);
  if (from.resourceType !== to.resourceType) throw new ExpectedError(`Cannot move ${source} to ${destination}: the type changes`);

  moveResource(state, from, to);
}

export function createStateCommand(): Command {
  const command = new Command('state').description('Advanced state management');

  command
    .command('list')
    .description('List resources in the state')
    .action(() =>
      runHere('Error listing state:', async ({ cwd, files }) => {
        const backend = await stateFile(cwd, files);
        const state = await new StateManager(backend).read();

        const deposed = inAddressOrder(state.deposed ?? {});
        if (Object.keys(state.resources).length === 0 && deposed.length === 0) {
          await reportEmpty(backend);
          return 0;
        }

        for (const [key] of inAddressOrder(state.resources)) console.log(key);
        for (const [key] of deposed) console.log(`${key} (deposed)`);
        return 0;
      })
    );

  command
    .command('show')
    .description('Show a resource in the state')
    .argument('<address>', 'Resource address')
    .action((address: string) =>
      runHere('Error showing resource:', async ({ cwd, files }) => {
        const manager = await getStateManager(cwd, files);
        const state = await manager.read();
        const resource = findResource(state, address);
        const parsed = Address.parse(address);
        const deposed = state.deposed && Object.hasOwn(state.deposed, parsed.toString()) ? state.deposed[parsed.toString()] : [];

        if (!resource && deposed.length === 0) {
          console.error(styleText('red', `Resource not found: ${printable(address)}`));
          return 1;
        }

        if (resource) {
          console.log(styleText('bold', `# ${address}${resource.tainted ? ' (tainted)' : ''}:`));
          printAttributes(resource.resourceType, resource.name, resource.attributes, resource.sensitive);
        }

        for (const object of deposed) {
          console.log(styleText('bold', `# ${address} deposed:`));
          printAttributes(parsed.resourceType, parsed.name, object.attributes, object.sensitive);
        }
        return 0;
      })
    );

  // No state yet is not a failure: a script gets exit 0 and nothing on stdout, and exit 1 only for a real one.
  command
    .command('pull')
    .description('Print the state as JSON')
    .action(() =>
      runHere('Error reading state:', async ({ cwd, files }) => {
        const backend = await stateFile(cwd, files);
        if (!(await backend.exists())) {
          console.error(styleText('yellow', printable(`No state found at ${backend.location}`)));
          return 0;
        }

        console.log(serializeState(await backend.read()));
        return 0;
      })
    );

  command
    .command('push')
    .description('Write a state from a file over the one here')
    .addArgument(new Argument('<file>', 'State file, as `state pull` prints it').argParser(fileName('file')))
    .addOption(lockTimeoutOption())
    .action((file: string, options: { lockTimeout?: number }) =>
      runHere('Error pushing state:', async ({ cwd, files }) => {
        const pushed = parseState(await readNamed(cwd, file), file);
        const manager = await getStateManager(cwd, files, options.lockTimeout);
        return underLock(manager, 'state push', async (held) => {
          if (!isToWrite(pushed, held, file)) {
            console.log(styleText('green', printable(`The state already holds what is in ${file}.`)));
            return 0;
          }

          await manager.write(pushed);
          console.log(styleText('green', printable(`Successfully pushed ${file}.`)));
          return 0;
        });
      })
    );

  command
    .command('mv')
    .description('Move an item in the state')
    .argument('<source>', 'Source address')
    .argument('<destination>', 'Destination address')
    .addOption(lockTimeoutOption())
    .action((source: string, destination: string, options: { lockTimeout?: number }) =>
      runHere('Error moving resource:', async ({ cwd, files }) => {
        const manager = await getStateManager(cwd, files, options.lockTimeout);
        return underLock(manager, 'state mv', async (state) => {
          if (!findResource(state, source)) throw new ExpectedError(`Source resource not found: ${source}`);

          if (findResource(state, destination)) throw new ExpectedError(`Destination resource already exists: ${destination}`);

          console.log(styleText('yellow', `Moving ${source} to ${destination}...`));

          checkedMove(state, source, destination);

          await manager.write(state);
          console.log(styleText('green', 'Successfully moved resource.'));
          return 0;
        });
      })
    );

  command
    .command('rm')
    .description('Remove instances from the state')
    .argument('<address>', 'Resource address')
    .addOption(lockTimeoutOption())
    .action((address: string, options: { lockTimeout?: number }) =>
      runHere('Error removing resource:', async ({ cwd, files }) => {
        const manager = await getStateManager(cwd, files, options.lockTimeout);
        return underLock(manager, 'state rm', async (state) => {
          const key = Address.parse(address).toString();

          if (!Object.hasOwn(state.resources, key) && !(state.deposed && Object.hasOwn(state.deposed, key))) throw new ExpectedError(`Resource not found in state: ${address}`);

          console.log(styleText('yellow', `Removing ${key}...`));
          delete state.resources[key];
          forgetDeposed(state, key);
          forgetDependencies(state, [Address.parse(key)]);

          await manager.write(state);
          console.log(styleText('green', 'Successfully removed resource.'));
          return 0;
        });
      })
    );

  return command;
}
