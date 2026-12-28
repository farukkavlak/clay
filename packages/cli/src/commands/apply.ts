import { Address, ExpectedError, isExpected, Output, reasonOf } from '@clay/core';
import { ConfigFiles, DiskFiles, PlannedFiles, RecordingFiles, RunEvent } from '@clay/orchestrator';
import { changedOutside, parsePlanFile, Plan, PlanAction, PlanFile, VariableInput } from '@clay/planner';
import { ConfigError } from '@clay/parser';
import { currentWorkspace, StateManager, UnsavedFile } from '@clay/state';
import { Argument, Command } from 'commander';
import { styleText } from 'node:util';

import { confirm } from '../confirm';
import { newOrchestrator } from '../engine';
import { describeError } from '../describeError';
import { fileName, readNamed } from '../fileName';
import { interruptible, stoppedAtOnce } from '../interruptible';
import { actionLine, changesNothing, destroyedLine, displayPlan, outputValue, readLine, shownType } from '../showPlan';
import { lockTimeoutOption, lockWait } from '../lockTimeoutOption';
import { parallelismOption } from '../parallelismOption';
import { printable } from '../printable';
import { loadPackages } from '../providerPackages';
import { refreshOption } from '../refreshOption';
import { givenFiles } from '../givenFiles';
import { givenInputs, varFlagOf, varOptions } from '../varOptions';
import { releasedAfter } from '../released';
import { runHere } from '../runHere';
import { inWorkspace, selectedState } from '../stateFile';

/** Counts as the plan summary does: a replace is one add and one destroy. */
function summarize(applied: PlanAction[], forgotten: number): string {
  const count = (type: PlanAction['type']) => applied.filter((action) => shownType(action) === type).length;
  const replaced = count('REPLACE');
  // A replace that made the new object first destroys the old one in a delete of its own, which counts there.
  const destroyedWithReplace = applied.filter((action) => shownType(action) === 'REPLACE' && !action.createBeforeDestroy).length;
  const moved = applied.filter((action) => action.movedFrom).length;
  const imported = applied.filter((action) => action.importedFrom !== undefined).length;
  const extra = [moved > 0 && `${moved} moved`, imported > 0 && `${imported} imported`, forgotten > 0 && `${forgotten} forgotten`].filter((part) => part !== false);

  return [`${count('CREATE') + replaced} added, ${count('UPDATE')} changed, ${count('DELETE') + destroyedWithReplace} destroyed`, ...extra].join(', ');
}

/** Resources deleted outside Clay that apply drops from state without an action. */
function forgotten(plan: Plan): number {
  // A deposed object's delete leaves the resource itself, which the provider may no longer find, to be forgotten.
  const acted = new Set(plan.actions.filter((action) => !action.deposed).map((action) => Address.of(action).toString()));

  return changedOutside(plan).filter((drift) => !Object.hasOwn(plan.prior, drift.address) && !acted.has(drift.address)).length;
}

/** What failed, and why. */
interface Failure {
  /** Of the action; a block that could not be worked out has none. */
  address?: string;
  error: Error;
}

/** Named by the action's address, if it has one; one about its configuration keeps where that is written, so it is shown with its line. */
function named({ address, error }: Failure): Error {
  if (address === undefined) return error;
  if (error instanceof ConfigError) return new ConfigError(`${address}: ${error.message}`, error.position, error, { cause: error });

  return new ExpectedError(`${address}: ${reasonOf(error)}`, { cause: error });
}

function printFailures(failures: Failure[], files: ConfigFiles): void {
  for (const failure of failures) console.error(styleText('red', 'Failed:'), describeError(named(failure), files));
}

/** One failure is the error itself; several are printed and counted. */
function failuresError(failures: Failure[], files: ConfigFiles): Error | undefined {
  if (failures.length <= 1) return failures.length === 1 ? named(failures[0]) : undefined;

  printFailures(failures, files);
  return new ExpectedError(`${failures.length} errors`);
}

function reportEvent(event: RunEvent, failures: Failure[], files: ConfigFiles): void {
  if (event.type === 'applied') console.log(actionLine(event.action, false));
  if (event.type === 'destroyed') console.log(destroyedLine(event.action));
  if (event.type === 'read') console.log(readLine(event.address, false));
  if (event.type === 'printed') console.log(`  ${Address.of(event.action).toString()} (${event.provisioner}): ${printable(event.line)}`);
  if (event.type === 'unsaved') console.error(styleText('red', 'The state could not be saved:'), describeError(event.error, files));
  if (event.type === 'failed') {
    if ('stateError' in event && event.stateError) console.error(styleText('red', 'The state could not be saved:'), describeError(event.stateError, files));
    failures.push({ address: 'action' in event ? Address.of(event.action).toString() : undefined, error: event.error });
  }
}

interface Ran {
  applied: PlanAction[];
  failures: Failure[];
  /** Given only by a run that finished. */
  outputs?: Record<string, Output>;
}

async function collect(events: AsyncGenerator<RunEvent>, files: ConfigFiles): Promise<Ran> {
  const ran: Ran = { applied: [], failures: [] };
  try {
    for await (const event of events) {
      reportEvent(event, ran.failures, files);
      if (event.type === 'applied') ran.applied.push(event.action);
      if (event.type === 'done') ran.outputs = event.outputs;
    }
  } catch (error) {
    // A crash after the failures must not hide them.
    printFailures(ran.failures, files);
    throw error;
  }

  return ran;
}

/** Never prints the state itself, which may hold secrets. */
function reportUnsaved({ unsaved, unsavedLeft }: StateManager, files: ConfigFiles): void {
  if (unsavedLeft)
    console.error(
      styleText('yellow', `The state holds all this run changed, but ${unsavedLeft.file} could not be removed, so remove it:`),
      describeError(unsavedLeft.error, files)
    );
  if (!unsaved) return;

  const { addresses, file, pushWith, failure } = unsaved;
  console.error(styleText('red', `What this run changed is not in the saved state: ${printable(addresses.join(', '))}`));
  if (failure) console.error(styleText('red', `The whole state could not be kept in ${file} either:`), describeError(failure.error, files));
  if (failure && !failure.before) return;

  const held = failure ? `The state from earlier in this run is in ${file}` : `The whole state is in ${file}`;
  console.error(styleText('yellow', `${held}, which may hold secrets.\nOnce the state can be written again, ${pushWith}.`));
}

/** How the messages name the run. */
const doing = (plan: Plan) => (plan.destroy ? 'Destroy' : 'Apply');

/** Returns the exit code, so the caller exits once the lock is released. `files` are those the run reads, which a failure is shown against. */
async function runAndReport(manager: StateManager, start: (signal: AbortSignal) => AsyncGenerator<RunEvent>, plan: Plan, files: ConfigFiles): Promise<number> {
  console.log(styleText('blue', '\napplying...'));

  const { value: ran, stopCode } = await interruptible((signal) => collect(start(signal), files)).finally(() => reportUnsaved(manager, files));
  const { applied, failures, outputs } = ran;
  // A run that finished before the signal reached it is complete.
  if (stopCode !== undefined && outputs === undefined) {
    printFailures(failures, files);
    console.error(styleText('yellow', `${doing(plan)} interrupted.${manager.unsaved ? '' : ' What finished is in the state; plan again to see what is left.'}`));
    return stopCode;
  }

  const failed = failuresError(failures, files);
  if (failed) throw failed;

  console.log(styleText('green', `\n${doing(plan)} complete! Resources: ${summarize(applied, forgotten(plan))}.`));

  if (outputs !== undefined && Object.keys(outputs).length > 0) {
    console.log(styleText('cyan', '\nOutputs:'));
    for (const [key, output] of Object.entries(outputs)) console.log(styleText('white', `  ${key} = ${outputValue(output)}`));
  }
  return 0;
}

async function confirmApply(autoConfirm: boolean, workspace: string): Promise<boolean> {
  return autoConfirm || confirm(`Do you want to perform these actions${inWorkspace(workspace)}?`);
}

interface RunFlags {
  parallelism?: number;
  lockTimeout?: number;
}

interface ApplyOptions extends RunFlags {
  yes: boolean;
  refresh: boolean;
  destroy: boolean;
  variables?: VariableInput[];
}

/**
 * Holds one lock from the plan to the end of the run, so a second run is refused before it asks anything. What stops the command before
 * the run starts releases it and exits at once. Returns the exit code.
 */
export async function applyFromDisk(cwd: string, recording: RecordingFiles, options: ApplyOptions): Promise<number> {
  const { workspace, backend } = await selectedState(cwd, recording);
  const unsavedFile = new UnsavedFile(cwd, workspace);
  const manager = new StateManager(backend, lockWait(options.lockTimeout), unsavedFile);
  const orchestrator = newOrchestrator(recording, manager, workspace, await loadPackages(cwd, recording), { root: cwd });

  return releasedAfter(manager, async () => {
    console.log(styleText('blue', `Calculating plan${inWorkspace(workspace)}...`));
    const plan = await stoppedAtOnce([manager], async () => {
      await manager.lock(options.destroy ? 'destroy' : 'apply');
      await unsavedFile.refuseIfThere();
      const { refresh, parallelism, destroy, variables } = options;
      return orchestrator.plan({ refresh, parallelism, destroy, variables });
    });

    displayPlan(plan);
    if (changesNothing(plan)) return 0;

    if (!(await stoppedAtOnce([manager], () => confirmApply(options.yes, workspace)))) {
      console.error(styleText('yellow', `${doing(plan)} cancelled.`));
      return 1;
    }

    // The plan's own record, so the run sees each file as the plan showed it, even if a file changed while the question was open.
    return runAndReport(manager, (signal) => orchestrator.runPlan(plan, { parallelism: options.parallelism, signal }), plan, recording);
  });
}

/** Errors name the user's file and say what to do. */
async function readPlanFile(cwd: string, planFileArg: string, files: ConfigFiles): Promise<PlanFile> {
  const content = await readNamed(cwd, planFileArg);

  try {
    return parsePlanFile(content, planFileArg);
  } catch (error) {
    if (!isExpected(error)) throw error;

    throw new ExpectedError(`${describeError(error, files)}. Run \`clay plan --out <file>\` again.`, { cause: error });
  }
}

function checkPlanWorkspace(cwd: string, planned: string): void {
  const current = currentWorkspace(cwd, process.env);
  if (planned !== current)
    throw new ExpectedError(`The plan was made in workspace "${planned}", and this is workspace "${current}". Select "${planned}", or plan again in "${current}".`);
}

async function executeApplyFromPlan(cwd: string, planFile: PlanFile, files: ConfigFiles, options: RunFlags): Promise<number> {
  const { parallelism } = options;
  checkPlanWorkspace(cwd, planFile.workspace);
  const { workspace, backend } = await selectedState(cwd, files);
  const unsavedFile = new UnsavedFile(cwd, workspace);
  const manager = new StateManager(backend, lockWait(options.lockTimeout), unsavedFile);

  console.log(styleText('blue', `Applying from saved plan${inWorkspace(workspace)}...`));
  console.log(styleText('gray', `Plan created: ${planFile.timestamp}`));

  displayPlan(planFile);
  if (changesNothing(planFile)) return 0;

  const orchestrator = newOrchestrator(files, manager, workspace, await loadPackages(cwd, files), { root: cwd });
  return releasedAfter(manager, async () => {
    await stoppedAtOnce([manager], async () => {
      await manager.lock('apply');
      await unsavedFile.refuseIfThere();
    });
    return runAndReport(manager, (signal) => orchestrator.runPlan(planFile, { parallelism, signal }), planFile, files);
  });
}

export function createApplyCommand() {
  const [varOption, varFileOption] = varOptions();
  return new Command('apply')
    .description('Create or update infrastructure')
    .option('-y, --yes', 'Approve changes automatically')
    .addOption(refreshOption())
    .addOption(parallelismOption())
    .addOption(lockTimeoutOption())
    .addOption(varOption)
    .addOption(varFileOption)
    .addArgument(new Argument('[plan-file]', 'Plan file to apply (optional)').argParser(fileName('plan-file')))
    .action((planFileArg: string | undefined, options) =>
      runHere('Apply failed:', async ({ cwd, files, showWith }) => {
        if (planFileArg === undefined) {
          const variables = await givenInputs(cwd, options);
          showWith(givenFiles(files, variables));
          return applyFromDisk(cwd, files, {
            yes: options.yes ?? false,
            refresh: options.refresh ?? true,
            destroy: false,
            parallelism: options.parallelism,
            lockTimeout: options.lockTimeout,
            variables,
          });
        }

        // The saved plan already chose whether to refresh.
        if (options.refresh !== undefined) throw new ExpectedError('--refresh is for a plan: a saved plan is applied as it was made');
        const varFlag = varFlagOf(options);
        if (varFlag) throw new ExpectedError(`${varFlag} is for a plan: a saved plan is applied with the values it was made with`);
        const planData = await readPlanFile(cwd, planFileArg, files);

        const planFiles = new RecordingFiles(new PlannedFiles(planData.files, new DiskFiles(cwd)));
        showWith(givenFiles(planFiles, planData.variables));
        return executeApplyFromPlan(cwd, planData, planFiles, { parallelism: options.parallelism, lockTimeout: options.lockTimeout });
      })
    );
}
