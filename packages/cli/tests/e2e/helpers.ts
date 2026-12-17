import { DiskFiles, Orchestrator, PlanOptions, RunEvent, RunOptions } from '@clay/orchestrator';
import { kit, Provider } from '@clay/provider';
import { ConfigError } from '@clay/parser';
import { Plan } from '@clay/planner';
import { localProvider } from '@clay/provider-local';
import { LocalBackend, StateManager } from '@clay/state';
import { ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';

/** The CLI as a user runs it. */
export const clay = path.resolve(__dirname, '../../bin/clay.js');

/** Longer than the time within which the same signal counts once. */
export const APART_MS = 600;

/** The engine as a test drives it: each call first writes `config` as main.clay, where the engine reads it. */
export class TestEngine {
  constructor(
    private engine: Orchestrator,
    private manager: StateManager,
    private write: (config: string) => Promise<void>
  ) {}

  /** A provider given as an instance stands for every instance a run makes, so a test can look into what the run did with it. */
  registerProvider(provider: Provider | (() => Provider)): void {
    this.engine.registerProvider(typeof provider === 'function' ? provider : () => provider);
  }

  async plan(config: string, options?: PlanOptions): Promise<Plan> {
    await this.write(config);
    return this.locked('plan', () => this.engine.plan(options));
  }

  async validate(config: string): Promise<void> {
    await this.write(config);
    return this.engine.validate();
  }

  async *runPlan(saved: Plan, config: string, options?: RunOptions): AsyncGenerator<RunEvent> {
    await this.write(config);
    if (this.manager.held) {
      yield* this.engine.runPlan(saved, options);
      return;
    }

    await this.manager.lock('apply');
    try {
      yield* this.engine.runPlan(saved, options);
    } catch (error) {
      await this.manager.unlockAfter(error);
    } finally {
      await this.manager.unlock();
    }
  }

  /** As a command runs it: under a lock taken for the call, unless the test holds one. */
  private async locked<T>(operation: string, work: () => Promise<T>): Promise<T> {
    if (this.manager.held) return work();

    await this.manager.lock(operation);
    try {
      return await work();
    } catch (error) {
      return await this.manager.unlockAfter(error);
    } finally {
      await this.manager.unlock();
    }
  }
}

/** An engine on the state and the files in `dir`, driven with each configuration written to main.clay there. */
export function engineIn(dir: string): TestEngine {
  const manager = new StateManager(new LocalBackend(dir));
  return new TestEngine(Orchestrator.create(manager, new DiskFiles(dir)), manager, (config) => fs.writeFile(path.join(dir, 'main.clay'), config, 'utf8'));
}

/** An engine on the state and the files in `dir`, with the providers given, or the local one where none is; a factory makes each run its own. */
export function orchestratorIn(dir: string, ...providers: (Provider | (() => Provider))[]): TestEngine {
  const engine = engineIn(dir);
  for (const provider of providers.length > 0 ? providers : [localProvider(kit, { root: dir })]) engine.registerProvider(provider);
  return engine;
}

/** What the CLI prints, with its colours taken out, run in `dir`. */
export async function clayOutput(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)('node', [clay, ...args], { cwd: dir });
  return stripVTControlCharacters(stdout);
}

/** What a run of the CLI printed, with its colours taken out, and the code it ended with. */
export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** A run of the CLI in `dir`, with `env` as its whole environment where one is given; a code other than 0 is returned, not thrown. */
export async function runIn(dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Ran> {
  try {
    const { stdout, stderr } = await promisify(execFile)('node', [clay, ...args], { cwd: dir, env });
    return { code: 0, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) };
  } catch (error) {
    // A process killed by a signal has no code, and is not a run that ended.
    if (!(error instanceof Error && 'code' in error && typeof error.code === 'number')) throw error;

    const { code, stdout, stderr } = error as Error & Ran;
    return { code, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) };
  }
}

/** What a run of the CLI in `dir` that fails printed, and the code it ended with. */
export async function failureIn(dir: string, ...args: string[]): Promise<Ran> {
  const ran = await runIn(dir, args);
  if (ran.code === 0) throw new Error('Expected the command to fail');

  return ran;
}

/** What a run of the CLI in `dir` that fails printed to stderr, with its colours taken out. */
export async function refusalIn(dir: string, ...args: string[]): Promise<string> {
  const { stderr } = await failureIn(dir, ...args);
  return stderr;
}

/** How a started command ended, and all it printed, with its colours taken out; one killed by a signal has no code. */
export interface Ended {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** A command started in a test: its process, what it has printed so far, and how it ends. */
export interface Started {
  child: ChildProcessWithoutNullStreams;
  stdout: () => string;
  stderr: () => string;
  /** Whether it has ended, by a code or by a signal. */
  gone: () => boolean;
  ended: Promise<Ended>;
}

export interface StartOptions {
  env?: NodeJS.ProcessEnv;
  nodeFlags?: string[];
  detached?: boolean;
}

/** Starts the CLI in `dir` and returns at once, so the test decides what to wait for. */
export function startIn(dir: string, args: string[], { env, nodeFlags = [], detached = false }: StartOptions = {}): Started {
  const child = spawn('node', [...nodeFlags, clay, ...args], { cwd: dir, env, detached });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const printed = () => ({ stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) });
  // Not 'exit': the end of the output may still be unread then.
  const ended = once(child, 'close').then(([code]) => ({ code: code as number | null, ...printed() }));

  const gone = () => child.exitCode !== null || child.signalCode !== null;

  return { child, stdout: () => printed().stdout, stderr: () => printed().stderr, gone, ended };
}

/** What package.json says, beside the name, of a package written in CommonJS, and of one written in ES modules. */
export const CJS = { main: 'index.js' };
export const ESM = { type: 'module', exports: './index.js' };

/** Puts the package `name`, whose only code is `code`, where a command run in `dir` finds it. */
export async function installPackage(dir: string, name: string, code: string, manifest: object = CJS): Promise<void> {
  const at = path.join(dir, 'node_modules', name);
  await fs.mkdir(at, { recursive: true });
  await fs.writeFile(path.join(at, 'package.json'), JSON.stringify({ name, ...manifest }));
  await fs.writeFile(path.join(at, 'index.js'), code);
}

/** Where `needle` first stands in `config`, as an error places it. */
export const placeOf = (config: string, needle: string) => {
  const before = config.slice(0, config.indexOf(needle)).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
};

/** The ConfigError a run is refused with; any other error is rethrown. */
export const errorOf = async (run: () => Promise<unknown>): Promise<ConfigError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof ConfigError) return error;

    throw error;
  }

  throw new Error('Expected the configuration to be refused');
};
