import { Address, isExpected, Resource, State } from '@clay/core';
import { Graph } from '@clay/graph';
import { ConfigError, ResourceBlock, spell } from '@clay/parser';
import { changesState, PlanAction } from '@clay/planner';
import { StateManager } from '@clay/state';

import { asError } from './asError';
import { GraphNode } from '../graph/nodes';
import { objectAt } from '../held';
import { Instances } from '../instances/Instances';
import { blockKey, NodeKey } from '../keys';
import { withPlace } from '../place';
import { ApplyNode, applyGraph, DestroyNode } from '../plan/applyGraph';
import { copyResources, moveAsPlanned, movesIn, PlannedFrom } from '../plan/moves';
import { checkImportedFrom, importsIn } from '../plan/imports';
import { ActionExecutor, Running } from './ActionExecutor';
import { Applying, ApplyVisitor, groupBy } from './ApplyVisitor';
import { LoadedConfig } from './ConfigLoader';
import { Pace } from './parallelism';
import { ProvisionerPrint } from './ProvisionerRunner';
import { RunEvent } from './RunEvent';
import { Approved, Checked, checkActedOnce, checkActionsHeld, checkActionsMatch, checkOutputsMatch, dataNamed, plannedOutputs, PlanMismatch } from './savedPlanChecks';
import { streamed } from './streamed';
import { Step, walkTogether } from './walkTogether';
import { isProvider } from '../graph/providerNodes';
import { ProviderRefusal } from '../providers/ProviderInstances';

/** In declared order, so the state does not depend on which resolved first; one not reached keeps its old value. */
function holdOutputs(state: State, { resolved, declared }: Applying): void {
  // Built from entries, so an output named `__proto__` is a key and not the prototype.
  state.outputs = Object.fromEntries(
    declared.flatMap((name) => {
      const output = resolved.get(name);
      return output === undefined ? [] : [[name, output]];
    })
  );
}

/** Held until nothing else runs, so a reader that stops at a failure cannot cut an action short. */
const isFailure = (event: RunEvent) => event.type === 'failed';

/** The fault of one block, which stops only what depends on it. A plan that does not match stops the run. */
const isOfBlock = (error: unknown): error is Error => (error instanceof ConfigError && !(error instanceof PlanMismatch)) || error instanceof ProviderRefusal;

/** Shown at the action's block, unless it has a place of its own; an object whose block is gone has none. */
function placedAt(block: ResourceBlock | undefined, action: PlanAction, error: unknown): unknown {
  return block ? withPlace(error, block.position, spell(block), Address.of(action)) : error;
}

/** State is written whole before the first action and after the last; each action in between records its own address, so a killed run loses nothing done before it. */
export class PlanRunner {
  constructor(
    private readonly stateManager: StateManager,
    private readonly executor: ActionExecutor,
    private readonly visitor: ApplyVisitor,
    private readonly instances: Instances
  ) {}

  async *run(saved: Approved & PlannedFrom, config: LoadedConfig, graph: Graph<GraphNode, NodeKey>, state: State, pace: Pace): AsyncGenerator<RunEvent> {
    const { actions } = saved;
    checkActedOnce(actions);
    checkActionsMatch(actions, graph, this.instances);
    const outputs = plannedOutputs(saved, state);
    checkOutputsMatch(outputs, config.mainProgram);
    const checked = { outputs, named: dataNamed(saved, graph) };
    checkImportedFrom(actions, importsIn(config.loadedModules));
    // Every move first, so each entry and every dependency on it is at its new address.
    moveAsPlanned(state, saved, movesIn(config.loadedModules));
    checkActionsHeld(actions, state);
    // Then every import, at the address the moves left free.
    Object.assign(state.resources, copyResources(saved.imported));
    this.executor.expect(actions, state);

    const order = applyGraph(graph, actions, state, saved.readAtApply);
    // The refreshed resources, the moves and the imports, which no action records.
    await this.stateManager.write(state);

    // Set before the last whole write, so one that fails is not tried again.
    let settled = false;
    try {
      yield { type: 'planned', actions };

      if (!(yield* this.applyInOrder(saved, checked, config, order, state, pace))) {
        settled = true;
        yield* this.writeWhole(state);
        return;
      }

      settled = true;
      await this.stateManager.write(state);
      yield { type: 'done', outputs: state.outputs ?? {} };
    } catch (error) {
      if (settled) throw error;
      settled = true;
      yield* this.writeWhole(state);
      throw error;
    } finally {
      // A run its caller stopped reading.
      if (!settled) await this.stateManager.write(state);
    }
  }

  /** Reported apart from what stopped the run, which stays the error; the journal still holds what the run did. */
  private async *writeWhole(state: State): AsyncGenerator<RunEvent> {
    try {
      await this.stateManager.write(state);
    } catch (error) {
      yield { type: 'unsaved', error: asError(error) };
    }
  }

  private async *applyInOrder(
    { actions, ...read }: Approved,
    { named, outputs }: Checked,
    config: LoadedConfig,
    graph: Graph<ApplyNode>,
    state: State,
    pace: Pace
  ): AsyncGenerator<RunEvent, boolean> {
    const applying: Applying = {
      named,
      outputs,
      read,
      byBlock: groupBy(
        actions.filter((action) => action.type !== 'DELETE'),
        (address) => blockKey(address.block())
      ),
      declared: config.mainProgram.flatMap((stmt) => (stmt.type === 'Output' ? [stmt.name] : [])),
      resolved: new Map(Object.entries(state.outputs ?? {})),
    };
    // Each replace's object destroyed before its block runs, kept for what it ignored.
    const destroyed = new Map<string, Resource>();
    const reach = (key: string) => this.reach(key, graph.getNode(key), applying, state, pace.signal, destroyed);

    try {
      return yield* walkTogether(graph.passing(isProvider(graph)), graph, reach, pace.parallelism, isFailure);
    } finally {
      holdOutputs(state, applying);
    }
  }

  /** A data source is not read once the run is stopped; locals and outputs are still worked out. */
  private async *reach(
    key: string,
    node: ApplyNode,
    applying: Applying,
    state: State,
    signal: AbortSignal | undefined,
    destroyed: Map<string, Resource>
  ): AsyncGenerator<RunEvent, Step<RunEvent>[] | false> {
    if (node.kind === 'wait') return [];
    if (node.kind === 'destroy') return [() => this.destroyApart(node, state, signal, destroyed)];
    if (signal?.aborted && node.kind === 'data') return false;

    const actions = yield* this.visit(key, node, applying, state);
    if (actions === false) return false;
    if (node.kind !== 'resource') return [];

    const resource = node.block;
    return actions.map((action) => {
      const running = { destroyed: destroyed.get(Address.of(action).toString()), resource };
      return () => this.step(action, state, signal, running);
    });
  }

  private async *visit(key: string, node: GraphNode, applying: Applying, state: State): AsyncGenerator<RunEvent, PlanAction[] | false> {
    try {
      return yield* this.visitor.visit(key, node, applying, state);
    } catch (error) {
      if (!isOfBlock(error)) throw error;

      yield { type: 'failed', error };
      return false;
    }
  }

  /** A delete, reported as any action, or a replace's object, which the replace's block makes again. */
  private destroyApart({ action, block }: DestroyNode, state: State, signal: AbortSignal | undefined, destroyed: Map<string, Resource>): AsyncGenerator<RunEvent, boolean> {
    if (action.type === 'DELETE') return this.step(action, state, signal, { resource: block });

    const address = Address.of(action);
    destroyed.set(address.toString(), objectAt(address, state));
    return this.destroyFirst(action, block, state, signal);
  }

  private async *step(action: PlanAction, state: State, signal?: AbortSignal, running: Running = {}): AsyncGenerator<RunEvent, boolean> {
    if (signal?.aborted) return false;

    // A no-op that changes nothing in state is not reported, but its dependencies are saved.
    const quiet = !changesState(action);
    if (!quiet) yield { type: 'started', action };

    const key = Address.of(action).toString();
    const before = Object.hasOwn(state.resources, key) ? state.resources[key] : undefined;
    // A create that fails after it made its object puts that one in place of the old.
    const lost = () => before !== undefined && !action.createBeforeDestroy && state.resources[key] !== before;
    if (!(yield* this.attempt(action, running.resource, state, (print) => this.executor.execute(action, state, { ...running, print }), lost))) return false;

    await this.stateManager.record(state, key);
    if (quiet) return true;

    yield { type: 'applied', action };
    return true;
  }

  /** Reported as it happens: the run may stop before the replace makes its new object. */
  private async *destroyFirst(action: PlanAction, block: ResourceBlock | undefined, state: State, signal?: AbortSignal): AsyncGenerator<RunEvent, boolean> {
    if (signal?.aborted) return false;
    if (!(yield* this.attempt(action, block, state, (print) => this.executor.destroy(action, state, print)))) return false;

    await this.stateManager.record(state, Address.of(action).toString());
    yield { type: 'destroyed', action };
    return true;
  }

  /** `lost` says whether the failed change destroyed the object, as a replace does before its create. What a provisioner prints is given as it comes. */
  private async *attempt(
    action: PlanAction,
    block: ResourceBlock | undefined,
    state: State,
    change: (print: ProvisionerPrint) => Promise<void>,
    lost = () => false
  ): AsyncGenerator<RunEvent, boolean> {
    try {
      yield* streamed<RunEvent, void>((emit) => change((provisioner, line) => emit({ type: 'printed', action, provisioner, line })));
      return true;
    } catch (error) {
      const stateError = await this.saveAfterFailure(state, Address.of(action).toString());
      if (lost()) yield { type: 'destroyed', action };
      const placed = placedAt(block, action, error);
      // A bug in Clay stops the run, as what it did next could not be relied on.
      if (!isExpected(placed)) throw placed;

      yield { type: 'failed', action, error: placed, stateError };
      return false;
    }
  }

  /** State is saved whatever the failure left. */
  private async saveAfterFailure(state: State, key: string): Promise<Error | undefined> {
    try {
      await this.stateManager.record(state, key);
      return undefined;
    } catch (error) {
      return asError(error);
    }
  }
}
