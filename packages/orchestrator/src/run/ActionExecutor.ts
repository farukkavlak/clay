import { AttributePath, isRecord, isUnknown, Schema } from '@clay/provider';
import { Address, DeposedObject, ExpectedError, isExpected, Resource, State, touchesSensitive } from '@clay/core';
import { ResourceBlock, spell } from '@clay/parser';
import { offApply, offFinal, offPlan, PlanAction } from '@clay/planner';
import { isDeepStrictEqual } from 'node:util';

import { conformValues, writtenAt } from '../values/conformValues';
import { deposedAt, objectAt } from '../held';
import { tryAt, withPlace } from '../place';
import { resourceBlockIn } from '../keys';
import { keepPrior } from '../plan/ignoredChanges';
import { ConfiguredProvider } from '../providers/ConfigHiding';
import { Answer, fitsState, madeIn, NoObject } from '../providers/answer';
import { heldBy, hidingReason, inconsistent } from '../providers/providerResult';
import { Limit } from '../providers/Limit';
import { ProviderInstances } from '../providers/ProviderInstances';
import { SameObjects } from '../checks/sameObject';
import { ReferenceResolver } from '../expressions/ReferenceResolver';
import { shown } from '../shown';
import { TypeMismatch, typedValues } from '../values/typed';
import { plainOf, sensitiveAmong, Value } from '../values/Value';
import { Versions } from '../values/Versions';
import { Ignoring, ResourcePlan, ResourcePlanner } from '../plan/ResourcePlanner';
import { ProvisionerPrint, ProvisionerRunner } from './ProvisionerRunner';

/** A create that failed half way may give a value it never came to know, which a state cannot hold. */
function withNulls(value: Record<string, unknown>): Record<string, unknown>;
function withNulls(value: unknown): unknown;
function withNulls(value: unknown): unknown {
  if (isUnknown(value)) return null;
  if (Array.isArray(value)) return value.map((item) => withNulls(item));

  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, withNulls(item)])) : value;
}

/** A value the block gives that is refused now, where the name or the value is written. */
function placedIn<T>(block: ResourceBlock, address: Address, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw withPlace(error, writtenAt(error, block), spell(block), address);
  }
}

interface Sending {
  inputs: Record<string, unknown>;
  after: Record<string, unknown>;
  sensitive: AttributePath[];
  /** Sensitive in the plan or now, so an error hides it whichever way the apply came to differ. */
  hidden: AttributePath[];
  schema: Schema;
}

/** What a create came to: an answer something of which can be kept, what it reported it made before, or both, and why it is refused. */
interface Created {
  answer?: Answer;
  /** Boxed, so a report of null is told apart from no report. */
  made?: { object: unknown };
  failure?: { error: unknown; /** The provider ended well, so it made something. */ ended: boolean };
}

const MAY_HAVE_MADE = 'The create may have made one that is not in the state. Look for it before the next apply, and import or remove it.';

/** The failure of a create of which nothing can be kept, though it may have made something. A bug in Clay stays one. */
function mayBeLost({ made, failure }: Created, problem: NoObject | undefined): unknown {
  const error = failure?.error;
  if (!isExpected(error) || !(made || failure?.ended)) return error;

  return new ExpectedError([error.message, ...(problem ? [problem.message] : []), MAY_HAVE_MADE].join('\n'), { cause: error });
}

/** Left out where no part is, so a value sensitive no more loses its mark. */
function mark(resource: Resource, sensitive: AttributePath[]): void {
  if (sensitive.length > 0) resource.sensitive = sensitive;
  else delete resource.sensitive;
}

/** An attribute the plan or the apply holds sensitive is named and not quoted. */
function offPlanMessage(off: NonNullable<ReturnType<typeof offPlan>>, hidden: AttributePath[]): string {
  if (touchesSensitive(hidden, [off.name])) return `the plan showed ${off.name}, which is sensitive, but it now comes to another value. Plan again.`;

  return `the plan showed ${off.name} = ${shown(off.planned)}, but it now comes to ${shown(off.resolved)}. Plan again.`;
}

/** After any it already has for the address, so the oldest goes first. A tainted object keeps nothing to run before its destroy. */
function depose(state: State, key: string, old: Resource): void {
  const left: DeposedObject = {
    ...(old.alias !== undefined && { alias: old.alias }),
    attributes: old.attributes,
    ...(old.sensitive && { sensitive: old.sensitive }),
    ...(old.dependencies && { dependencies: old.dependencies }),
    ...(old.destroyProvisioners && !old.tainted && { destroyProvisioners: old.destroyProvisioners }),
  };

  state.deposed = { ...state.deposed, [key]: [...(state.deposed?.[key] ?? []), left] };
}

/** What the block says now, so the state has it once the block is gone. */
function protect(resource: Resource, { preventDestroy }: PlanAction): void {
  if (preventDestroy) resource.preventDestroy = true;
  else delete resource.preventDestroy;
}

/** What an action runs with beside the plan. */
export interface Running {
  destroyed?: Resource;
  /**
   * The block it is made from: what it gives is resolved again for a create, an update or a replace, and its provisioners run in order
   * on the object a create makes, or are kept to run before it is destroyed. A delete has it only where it is still written.
   */
  resource?: ResourceBlock;
  print?: ProvisionerPrint;
}

export class ActionExecutor {
  constructor(
    private readonly providers: ProviderInstances,
    private readonly provisioners: ProvisionerRunner,
    private readonly resolver: ReferenceResolver,
    private readonly planner: ResourcePlanner,
    private readonly sameObjects: SameObjects,
    private readonly versions: Versions,
    private readonly limit: Limit
  ) {}

  /** Before the run, so a create onto an object the run will destroy is refused. */
  expect(actions: PlanAction[], currentState: State): void {
    this.sameObjects.expect(actions, currentState);
  }

  /**
   * `destroyed` is the object of a replace that was destroyed before it, so that only the create is left. `resource` is the block the
   * action is made from.
   */
  async execute(action: PlanAction, currentState: State, running: Running = {}): Promise<void> {
    // A no-op only updates what state keeps beside the values, so it needs no provider.
    if (action.type === 'NO_OP') {
      await this.recordUnchanged(action, currentState, running);
      return;
    }
    if (action.type === 'DELETE') {
      await (action.deposed ? this.executeDeleteDeposed(action, currentState, running.print) : this.destroy(action, currentState, running.print));
      return;
    }

    const provider = this.providers.get(action);

    switch (action.type) {
      case 'CREATE': {
        await this.executeCreate(action, provider, currentState, running);
        break;
      }
      case 'UPDATE': {
        await this.executeUpdate(action, provider, currentState, running);
        break;
      }
      case 'REPLACE': {
        await this.executeReplace(action, provider, currentState, running);
        break;
      }
      default: {
        throw new Error(`Unknown action type: ${action.type}`);
      }
    }
  }

  /**
   * Resolved again now that earlier actions have run, and each value the plan knew must match.
   * The provider then validates and plans again before anything changes, since the plan could not validate unknown values,
   * and what the object now is must be no other object's.
   */
  private async sendingFor(action: PlanAction, block: ResourceBlock | undefined, currentState: State, destroyed?: Resource): Promise<Sending> {
    if (!block) throw new Error(`${action.type} action missing the block it is made from`);
    if (!action.planned) throw new Error(`${action.type} action missing the values it was planned with`);
    if (!action.after) throw new Error(`${action.type} action missing what its provider planned`);

    const type = action.resourceType;
    const schema = await this.limit.run(() => this.providers.schema(type));
    const inputs = this.inputsOf(block, currentState, Address.of(action));
    const ignoring = this.ignoringFor(action, currentState, destroyed);
    const conformed = placedIn(block, Address.of(action), () => conformValues(type, schema, inputs));
    const off = offPlan(schema, action.planned, ignoring ? keepPrior(conformed, [], ignoring.prior, ignoring.paths).config : conformed);
    const hidden = [...(action.sensitive ?? []), ...sensitiveAmong(inputs)];
    if (off) throw new ExpectedError(offPlanMessage(off, hidden));

    const final = await this.finalPlan(action, schema, action.after, inputs, currentState, hidden, ignoring);
    await this.sameObjects.claim(action, final.after, hidden, currentState);
    return { inputs: final.config, after: final.after, sensitive: final.sensitive, hidden, schema };
  }

  /** As the plan reads them, each placed where it is written. */
  private inputsOf(block: ResourceBlock, state: State, address: Address): Record<string, Value> {
    const declaration = spell(block);

    return Object.fromEntries(
      Object.entries(block.attributes).map(([name, value]) => [name, tryAt(value.position, declaration, address, () => this.resolver.resolveValue(value, state, address))])
    );
  }

  /** The paths the plan left as the state has them. A replace is still held when this runs, unless it was destroyed first. */
  private ignoringFor(action: PlanAction, currentState: State, destroyed?: Resource): Ignoring | undefined {
    return action.ignored ? { prior: destroyed ?? objectAt(Address.of(action), currentState), paths: action.ignored } : undefined;
  }

  /** A replace is planned as a create. The approved plan's known values must still hold. */
  private async finalPlan(
    action: PlanAction,
    schema: Schema,
    after: Record<string, unknown>,
    inputs: Record<string, Value>,
    currentState: State,
    hidden: AttributePath[],
    ignoring: Ignoring | undefined
  ): Promise<ResourcePlan> {
    const type = action.resourceType;
    const current = action.type === 'UPDATE' ? objectAt(Address.of(action), currentState) : undefined;
    const final = await this.planner.plan(this.providers.get(action), type, schema, current, inputs, ignoring);
    if (final.replace) throw new ExpectedError(`${type} planned at apply to replace what the plan changed in place, which is a bug in the provider`);

    const mismatches = offFinal(schema, after, final.after);
    if (mismatches.length > 0) throw inconsistent(type, 'plan', mismatches, hidden);

    return final;
  }

  /** Sets are reordered as a plan holds them, so the two compare. The resource exists whatever it holds, so data off its schema is kept as returned. */
  private typedOrAsReturned(schema: Schema, values: Record<string, unknown>): Record<string, unknown> {
    try {
      return plainOf(typedValues(schema, values));
    } catch (error) {
      if (!(error instanceof TypeMismatch)) throw error;
      return values;
    }
  }

  /** What the state keeps of an answer, and the names of what it cannot hold. */
  private returned({ schema }: Sending, { values, unheld }: Answer): { attributes: Record<string, unknown>; lost: ReadonlySet<string> } {
    const held = Object.entries(this.typedOrAsReturned(schema, values));
    const lost = new Set([...unheld.keys(), ...held.filter(([, value]) => !fitsState(value)).map(([name]) => name)]);

    return { attributes: Object.fromEntries(held.filter(([name]) => !lost.has(name))), lost };
  }

  /** A value the state cannot hold stays as it was, with its marks, since the object may be found by it. */
  private keepUpdated(resource: Resource, sending: Sending, updated: Answer): void {
    const { attributes, lost } = this.returned(sending, updated);
    const before = Object.entries(resource.attributes).filter(([name]) => lost.has(name));
    const marked = (resource.sensitive ?? []).filter((path) => lost.has(String(path[0])) && !sending.sensitive.some((other) => isDeepStrictEqual(other, path)));

    resource.attributes = Object.fromEntries([...Object.entries(attributes), ...before]);
    mark(resource, [...sending.sensitive, ...marked]);
  }

  /** Runs after the result is in state, since the resource exists whatever its schema or the plan said. */
  private holdToPlan(type: string, { inputs, after, hidden, schema }: Sending, returned: Answer): void {
    const mismatches = offApply(schema, after, inputs, plainOf(heldBy(type, 'returned', schema, returned)));
    if (mismatches.length > 0) throw inconsistent(type, 'apply', mismatches, hidden);
  }

  private async executeReplace(action: PlanAction, provider: ConfiguredProvider, currentState: State, running: Running): Promise<void> {
    const { resource, destroyed } = running;
    // Checked before the delete, so a value off the plan or refused by the provider leaves the resource untouched, unless it was destroyed first.
    const sending = await this.sendingFor(action, resource, currentState, destroyed);
    if (destroyed) {
      await this.create(action, provider, currentState, sending, running);
      return;
    }
    if (action.createBeforeDestroy) {
      // The old object stays the current one until the new one exists, so a create that fails before it makes anything leaves it current.
      await this.create(action, provider, currentState, sending, running, objectAt(Address.of(action), currentState));
      return;
    }

    await this.destroy(action, currentState, running.print);
    await this.create(action, provider, currentState, sending, running);
  }

  private async executeCreate(action: PlanAction, provider: ConfiguredProvider, currentState: State, running: Running = {}): Promise<void> {
    await this.create(action, provider, currentState, await this.sendingFor(action, running.resource, currentState), running);
  }

  private async askToCreate({ resourceType }: PlanAction, provider: ConfiguredProvider, { inputs, after, hidden, schema }: Sending): Promise<Created> {
    let made: Created['made'];
    const request = {
      config: inputs,
      planned: after,
      made: (object: Record<string, unknown>) => {
        made = { object };
      },
    };

    let ended = false;
    try {
      const sent = [{ sensitive: hidden, values: [inputs, after] }];
      const returned: unknown = await hidingReason(resourceType, sent, () => this.limit.run(() => provider.create(resourceType, request)), 'to create');
      ended = true;
      const { answer, problem } = madeIn(resourceType, 'returned', schema, returned);
      return { answer, made, failure: problem && { error: problem, ended } };
    } catch (error) {
      return { made, failure: { error, ended } };
    }
  }

  /** `replacing` is the object a replace made first leaves deposed, once the new one is in state. */
  private async create(action: PlanAction, provider: ConfiguredProvider, currentState: State, sending: Sending, { resource, print }: Running, replacing?: Resource): Promise<void> {
    const created = await this.askToCreate(action, provider, sending);
    const { answer, failure } = created;
    const { attributes, problem } = this.known(action, sending, created);
    if (failure && Object.values(attributes).every((value) => value === null)) throw mayBeLost(created, problem);

    // Whatever the failure, what the provider made exists, so the state keeps it.
    const kept = this.keep(action, currentState, sending, attributes, replacing);
    try {
      if (failure) throw failure.error;
      if (answer) this.holdToPlan(action.resourceType, sending, answer);
    } catch (error) {
      // Not what the plan approved, so the next plan replaces it.
      kept.tainted = true;
      throw error;
    }
    if (resource) await this.provisioners.provision({ address: Address.of(action), declaration: spell(resource), print }, resource, currentState);
  }

  /** What the state can hold of an object made: as the create answered, and as it reported before where the answer cannot say. */
  private known({ resourceType }: PlanAction, sending: Sending, { answer, made }: Created): { attributes: Record<string, unknown>; problem?: NoObject } {
    const { attributes, lost } = answer ? this.returned(sending, answer) : { attributes: {}, lost: undefined };
    if (!made) return { attributes };

    try {
      const { values, unheld } = madeIn(resourceType, 'reported it made', sending.schema, made.object).answer;
      const reported = this.returned(sending, { values: withNulls(values), unheld }).attributes;
      const filling = Object.entries(reported).filter(([name]) => !lost || lost.has(name));
      return { attributes: Object.fromEntries([...Object.entries(attributes), ...filling]) };
    } catch (error) {
      if (!(error instanceof NoObject)) throw error;
      return { attributes, problem: error };
    }
  }

  /** The object a create made becomes the current one. */
  private keep(action: PlanAction, currentState: State, { sensitive }: Sending, attributes: Record<string, unknown>, replacing: Resource | undefined): Resource {
    const address = Address.of(action);
    const key = address.toString();
    const kept: Resource = {
      ...address.fields(),
      ...(action.alias !== undefined && { alias: action.alias }),
      attributes,
      dependencies: action.dependencies ?? [],
    };
    currentState.resources[key] = kept;
    if (replacing) depose(currentState, key, replacing);
    mark(kept, sensitive);
    protect(kept, action);
    this.wrote(action);

    return kept;
  }

  private async executeUpdate(action: PlanAction, provider: ConfiguredProvider, currentState: State, { resource }: Running = {}): Promise<void> {
    const sending = await this.sendingFor(action, resource, currentState);

    const currentResource = objectAt(Address.of(action), currentState);
    const request = { prior: currentResource.attributes, config: sending.inputs, planned: sending.after };

    const sent = [
      { sensitive: sending.hidden, values: [request.config, request.planned] },
      { sensitive: currentResource.sensitive ?? [], values: [request.prior] },
    ];
    const answer: unknown = await hidingReason(action.resourceType, sent, () => this.limit.run(() => provider.update(action.resourceType, request)), 'to update');
    const { answer: updated, problem } = madeIn(action.resourceType, 'returned', sending.schema, answer);
    this.keepUpdated(currentResource, sending, updated);
    currentResource.dependencies = action.dependencies ?? [];
    protect(currentResource, action);
    this.wrote(action);
    await this.provisioners.keepForDestroy(Address.of(action), resource, currentState);
    if (problem) throw problem;
    this.holdToPlan(action.resourceType, sending, updated);
  }

  /** Dependencies, which parts are sensitive, whether a destroy is prevented and what runs before it can change while values do not, so a no-op still updates them. */
  private async recordUnchanged(action: PlanAction, currentState: State, { resource }: Running): Promise<void> {
    const object = objectAt(Address.of(action), currentState);

    object.dependencies = action.dependencies ?? [];
    mark(object, action.sensitive ?? []);
    protect(object, action);
    this.wrote(action);
    await this.provisioners.keepForDestroy(Address.of(action), resource, currentState);
  }

  /** One at a time, oldest first, each after what it kept to run before its destroy, and gone from state once destroyed, so a failure leaves the rest to the next run. */
  private async executeDeleteDeposed(action: PlanAction, currentState: State, print?: ProvisionerPrint): Promise<void> {
    const address = Address.of(action);
    const objects = deposedAt(address, currentState);

    while (objects.length > 0) {
      const [object] = objects;
      await this.provisioners.runBeforeDestroy(object, print);
      const provider = this.providers.get({ resourceType: action.resourceType, alias: object.alias });
      await hidingReason(
        action.resourceType,
        [{ sensitive: object.sensitive ?? [], values: [object.attributes] }],
        () => this.limit.run(() => provider.delete(action.resourceType, object.attributes)),
        'to destroy'
      );
      objects.shift();
    }

    // Read again, as a replace may have left an object at another address meanwhile.
    const { [address.toString()]: _destroyed, ...others } = currentState.deposed ?? {};
    if (Object.keys(others).length > 0) currentState.deposed = others;
    else delete currentState.deposed;
  }

  /** By the instance that made the object, which a replace may have moved to another. A replace that destroys first calls it on its own. */
  async destroy(action: PlanAction, currentState: State, print?: ProvisionerPrint): Promise<void> {
    const object = objectAt(Address.of(action), currentState);
    const provider = this.providers.get(object);
    await this.provisioners.runBeforeDestroy(object, print);
    const { attributes, sensitive = [] } = object;
    await hidingReason(action.resourceType, [{ sensitive, values: [attributes] }], () => this.limit.run(() => provider.delete(action.resourceType, attributes)), 'to destroy');
    delete currentState.resources[Address.of(action).toString()];
    this.wrote(action);
  }

  /** Before any check that may throw: state already holds the write. */
  private wrote(action: PlanAction): void {
    this.versions.changed(resourceBlockIn(Address.of(action)));
  }
}
