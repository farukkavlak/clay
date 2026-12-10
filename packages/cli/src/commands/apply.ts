import { Address, jsonText, Output, reasonOf, SENSITIVE } from '@clay/core';
import { ConfigFiles, DiskFiles, InMemoryFiles, RecordingFiles, RunEvent } from '@clay/orchestrator';
import { changedOutside, parsePlanFile, Plan, PlanAction, PlanFile, VariableInput } from '@clay/planner';
import { currentWorkspace, StateManager } from '@clay/state';
import { Argument, Command } from 'commander';
import fs from 'node:fs/promises';
import { styleText } from 'node:util';

import { exitWritten } from '../exit';
import { confirm } from '../confirm';
import { newOrchestrator } from '../engine';
import { describeError } from '../describeError';
import { fileName } from '../fileName';
import { interruptible, stoppedAtOnce } from '../interruptible';
import { actionLine, changesNothing, destroyedLine, displayPlan, readLine, shownType } from '../showPlan';
import { lockTimeoutOption, lockWait } from '../lockTimeoutOption';
import { parallelismOption } from '../parallelismOption';
import { messageOf, printable } from '../printable';
import { loadPackages } from '../providerPackages';
import { refreshOption } from '../refreshOption';
import { givenFiles } from '../givenFiles';
import { givenInputs, varFlagOf, varOptions } from '../varOptions';
import { releasedAfter } from '../released';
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

function printFailures(failures: string[]): void {
  for (const failure of failures) console.error(styleText('red', 'Failed:'), printable(failure));
}

/** One failure is the error itself; several are printed and counted. */
function failuresError(failures: string[]): Error | undefined {
  if (failures.length <= 1) return failures.length === 1 ? new Error(failures[0]) : undefined;

  printFailures(failures);
  return new Error(`${failures.length} actions failed`);
}

function reportEvent(event: RunEvent, failures: string[]): void {
  if (event.type === 'applied') console.log(actionLine(event.action, false));
  if (event.type === 'destroyed') console.log(destroyedLine(event.action));
  if (event.type === 'read') console.log(readLine(event.address, false));
  if (event.type === 'printed') console.log(`  ${Address.of(event.action).toString()} (${event.provisioner}): ${printable(event.line)}`);
  if (event.type === 'unsaved') console.error(styleText('red', 'The state could not be saved:'), messageOf(event.error));
  if (event.type === 'failed') {
    if (event.stateError) console.error(styleText('red', 'The state could not be saved:'), messageOf(event.stateError));
    failures.push(`${Address.of(event.action).toString()}: ${reasonOf(event.error)}`);
  }
}

interface Ran {
  applied: PlanAction[];
  failures: string[];
  /** Given only by a run that finished. */
  outputs?: Record<string, Output>;
}

async function collect(events: AsyncGenerator<RunEvent>): Promise<Ran> {
  const ran: Ran = { applied: [], failures: [] };
  try {
    for await (const event of events) {
      reportEvent(event, ran.failures);
      if (event.type === 'applied') ran.applied.push(event.action);
      if (event.type === 'done') ran.outputs = event.outputs;
    }
  } catch (error) {
    // A crash after the failures must not hide them.
    printFailures(ran.failures);
    throw error;
  }

  return ran;
}

/** How the messages name the run. */
const doing = (plan: Plan) => (plan.destroy ? 'Destroy' : 'Apply');

/** Returns the exit code, so the caller exits once the lock is released. */
async function runAndReport(start: (signal: AbortSignal) => AsyncGenerator<RunEvent>, plan: Plan): Promise<number> {
  console.log(styleText('blue', '\napplying...'));

  const { value: ran, stopCode } = await interruptible((signal) => collect(start(signal)));
  const { applied, failures, outputs } = ran;
  // A run that finished before the signal reached it is complete.
  if (stopCode !== undefined && outputs === undefined) {
    printFailures(failures);
    console.error(styleText('yellow', `${doing(plan)} interrupted. What finished is in the state; plan again to see what is left.`));
    return stopCode;
  }

  const failed = failuresError(failures);
  if (failed) throw failed;

  console.log(styleText('green', `\n${doing(plan)} complete! Resources: ${summarize(applied, forgotten(plan))}.`));

  if (outputs !== undefined && Object.keys(outputs).length > 0) {
    console.log(styleText('cyan', '\nOutputs:'));
    for (const [key, { value, sensitive }] of Object.entries(outputs)) console.log(styleText('white', `  ${key} = ${sensitive ? SENSITIVE : jsonText(value)}`));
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
  const manager = new StateManager(backend, lockWait(options.lockTimeout));
  const packaged = await loadPackages(cwd, recording);
  const planner = newOrchestrator(recording, manager, workspace, packaged, { root: cwd });

  return releasedAfter(manager, async () => {
    console.log(styleText('blue', `Calculating plan${inWorkspace(workspace)}...`));
    const plan = await stoppedAtOnce([manager], async () => {
      await manager.lock(options.destroy ? 'destroy' : 'apply');
      const { refresh, parallelism, destroy, variables } = options;
      return planner.plan({ refresh, parallelism, destroy, variables });
    });
    // What the plan read, so the run does not read files changed while the question was open.
    const files = new InMemoryFiles(recording.snapshot());

    displayPlan(plan);
    if (changesNothing(plan)) return 0;

    if (!(await stoppedAtOnce([manager], () => confirmApply(options.yes, workspace)))) {
      console.error(styleText('yellow', `${doing(plan)} cancelled.`));
      return 1;
    }

    return runAndReport((signal) => newOrchestrator(files, manager, workspace, packaged, { root: cwd }).runPlan(plan, { parallelism: options.parallelism, signal }), plan);
  });
}

/** Errors name the user's file and say what to do. */
async function readPlanFile(planFileArg: string, files: ConfigFiles): Promise<PlanFile> {
  let content: string;

  try {
    content = await fs.readFile(planFileArg, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

    throw new Error(`${planFileArg} not found`, { cause: error });
  }

  try {
    return parsePlanFile(content, planFileArg);
  } catch (error) {
    throw new Error(`${describeError(error, files)}. Run \`clay plan --out <file>\` again.`, { cause: error });
  }
}

function checkPlanWorkspace(cwd: string, planned: string): void {
  const current = currentWorkspace(cwd, process.env);
  if (planned !== current) throw new Error(`The plan was made in workspace "${planned}", and this is workspace "${current}". Select "${planned}", or plan again in "${current}".`);
}

async function executeApplyFromPlan(cwd: string, planFile: PlanFile, files: ConfigFiles, options: RunFlags): Promise<number> {
  const { parallelism } = options;
  checkPlanWorkspace(cwd, planFile.workspace);
  const { workspace, backend } = await selectedState(cwd, files);
  const manager = new StateManager(backend, lockWait(options.lockTimeout));

  console.log(styleText('blue', `Applying from saved plan${inWorkspace(workspace)}...`));
  console.log(styleText('gray', `Plan created: ${planFile.timestamp}`));

  displayPlan(planFile);
  if (changesNothing(planFile)) return 0;

  const orchestrator = newOrchestrator(files, manager, workspace, await loadPackages(cwd, files), { root: cwd });
  return releasedAfter(manager, async () => {
    await stoppedAtOnce([manager], () => manager.lock('apply'));
    return runAndReport((signal) => orchestrator.runPlan(planFile, { parallelism, signal }), planFile);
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
    .action(async (planFileArg: string | undefined, options) => {
      const cwd = process.cwd();
      const recording = new RecordingFiles(new DiskFiles(cwd));
      let files: ConfigFiles = recording;
      let code: number;

      try {
        if (planFileArg === undefined) {
          const variables = await givenInputs(cwd, options);
          files = givenFiles(recording, variables);
          code = await applyFromDisk(cwd, recording, {
            yes: options.yes ?? false,
            refresh: options.refresh ?? true,
            destroy: false,
            parallelism: options.parallelism,
            lockTimeout: options.lockTimeout,
            variables,
          });
        } else {
          // The saved plan already chose whether to refresh.
          if (options.refresh !== undefined) throw new Error('--refresh is for a plan: a saved plan is applied as it was made');
          const varFlag = varFlagOf(options);
          if (varFlag) throw new Error(`${varFlag} is for a plan: a saved plan is applied with the values it was made with`);
          const planData = await readPlanFile(planFileArg, files);

          const planFiles = new InMemoryFiles(planData.files);
          files = givenFiles(planFiles, planData.variables);
          code = await executeApplyFromPlan(cwd, planData, planFiles, { parallelism: options.parallelism, lockTimeout: options.lockTimeout });
        }
      } catch (error: unknown) {
        console.error(styleText('red', 'Apply failed:'), describeError(error, files));
        code = 1;
      }
      if (code !== 0) await exitWritten(code);
    });
}
