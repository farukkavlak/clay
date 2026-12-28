import { AttributePath, containsUnknown, own, planFromSchema, PlannedChange, PlanRequest, Schema, valueAt } from '@clay/provider';
import { ExpectedError, isAttributePaths, Resource, sensitiveUnder, touchesSensitive } from '@clay/core';
import { isDeepStrictEqual } from 'node:util';

import { conformed } from '../values/conformValues';
import { keepPrior } from './ignoredChanges';
import { ConfiguredProvider } from '../providers/ConfigHiding';
import { answerOf, partsIn } from '../providers/answer';
import { heldBy, hidingReason, undisclosed } from '../providers/providerResult';
import { Limit } from '../providers/Limit';
import { ProviderInstances } from '../providers/ProviderInstances';
import { shown } from '../shown';
import { marksOf } from '../values/schemaMarks';
import { plainOf, sensitiveAmong, Value, valueOf, withSensitive } from '../values/Value';

/** The resource as it is held now, and the paths of it the configuration does not change. */
export interface Ignoring {
  prior: Resource;
  paths: AttributePath[];
}

/** `config` is converted to the schema, as the provider receives it. `sensitive` holds the steps to each sensitive part of it. */
export interface Configured {
  config: Record<string, unknown>;
  sensitive: AttributePath[];
}

export interface ResourcePlan extends Configured {
  after: Record<string, unknown>;
  replace: boolean;
  /** On a replace: the attributes whose change forces it. Left out where none does, as for a tainted object. */
  forcedBy?: string[];
}

/** Kept out of the configuration, so a message never says the configuration sets what it left out. */
function withDefaults(config: Record<string, unknown>, schema: Schema): Record<string, unknown> {
  const defaults = Object.entries(schema).filter(([name, { default: given }]) => given !== undefined && !Object.hasOwn(config, name));

  return { ...config, ...Object.fromEntries(defaults.map(([name, definition]) => [name, definition.default])) };
}

/** The configuration with its defaults, plus computed values from the refresh that the configuration does not set. */
function proposed(prior: Record<string, unknown>, config: Record<string, unknown>, schema: Schema): Record<string, unknown> {
  const kept = Object.entries(prior).filter(([name]) => Object.hasOwn(schema, name) && schema[name].computed && !Object.hasOwn(config, name));

  return { ...withDefaults(config, schema), ...Object.fromEntries(kept) };
}

/** The paths whose value actually changes, the only ones that replace. */
function forcing(paths: AttributePath[], prior: Record<string, unknown>, after: Record<string, unknown>): AttributePath[] {
  return paths.filter((path) => !isDeepStrictEqual(valueAt(prior, path), valueAt(after, path)));
}

/** Attributes alone, since a step below one may be a key of a sensitive value. */
function forcedByOf(paths: AttributePath[]): Pick<ResourcePlan, 'forcedBy'> {
  const names = new Set(paths.map(([name]) => name).filter((name) => typeof name === 'string'));

  return names.size > 0 ? { forcedBy: [...names] } : {};
}

/** `against` names where the value came from: the configuration, or the default for one it left out. */
function plannedOtherwise(type: string, name: string, got: unknown, against: string, sensitive: readonly AttributePath[]): string {
  if (touchesSensitive(sensitive, [name])) return `${type} planned ${undisclosed([name])}`;

  return `${type} planned ${name} = ${shown(got)}, but ${against}`;
}

/** The provider may not change a value the configuration sets, or the default of one it leaves out. */
function checkPlanned(type: string, schema: Schema, config: Record<string, unknown>, after: Record<string, unknown>, sensitive: readonly AttributePath[]): void {
  const given = withDefaults(config, schema);
  for (const [name, value] of Object.entries(given)) {
    const got = own(after, name);
    if (isDeepStrictEqual(got, value)) continue;

    const against = Object.hasOwn(config, name) ? `the configuration sets ${shown(value)}` : `its default is ${shown(value)}`;
    throw new ExpectedError(plannedOtherwise(type, name, got, against, sensitive));
  }

  for (const name of Object.keys(after))
    if (!Object.hasOwn(given, name) && !(Object.hasOwn(schema, name) && schema[name].computed))
      throw new ExpectedError(`${type} planned ${name}, which the configuration does not set and ${type} does not compute`);
}

/** An update may not plan a `kept` value as unknown: it is fixed from create until replace. */
function checkKept(type: string, schema: Schema, prior: Record<string, unknown>, after: Record<string, unknown>): void {
  for (const name of Object.keys(schema)) {
    if (!schema[name].kept || !containsUnknown(own(after, name))) continue;

    if (!Object.hasOwn(prior, name))
      throw new ExpectedError(
        `the state holds no ${name}, which ${type} keeps until the resource is replaced. Restore the state from its backup, or remove the resource with clay state rm`
      );
    throw new ExpectedError(`${type} planned ${name} as known after apply on a change in place, though it keeps it until it is replaced, which is a bug in the provider`);
  }
}

function valuesOf(schema: Schema, { config, sensitive }: { config: Record<string, unknown>; sensitive: AttributePath[] }): Record<string, Value> {
  return Object.fromEntries(Object.entries(config).map(([name, data]) => [name, withSensitive(valueOf(schema[name].type, data), sensitiveUnder(sensitive, name))]));
}

export class ResourcePlanner {
  constructor(
    private readonly providers: ProviderInstances,
    private readonly limit: Limit
  ) {}

  /**
   * Validates first, since planning invalid values means nothing. Unknown values are validated again at apply.
   * An ignored path is as `ignoring.prior` held it before anything reads the configuration, so a change there plans nothing.
   */
  async plan(
    provider: ConfiguredProvider,
    type: string,
    schema: Schema,
    current: Resource | undefined,
    written: Record<string, Value>,
    ignoring?: Ignoring
  ): Promise<ResourcePlan> {
    const { config, sensitive } = await this.validated(type, schema, written, ignoring);
    if (!current) return { ...(await this.create(provider, type, schema, config, sensitive)), sensitive };

    let forced: AttributePath[] = [];
    // A tainted object is replaced whatever the configuration says.
    if (!current.tainted) {
      const request = { prior: current.attributes, proposed: proposed(current.attributes, config, schema), config };
      const change = await this.ask(provider, type, schema, request, sensitive, current.sensitive);
      forced = forcing(change.replace, current.attributes, change.after);
      if (forced.length === 0) {
        checkKept(type, schema, current.attributes, change.after);
        return { after: change.after, replace: false, config, sensitive };
      }
    }

    // The old resource's values go with it, so the new one is planned from nothing.
    return { ...(await this.create(provider, type, schema, config, sensitive)), replace: true, ...forcedByOf(forced), sensitive };
  }

  /** The configuration as the provider receives it, once the provider has checked it. */
  async configOf(type: string, schema: Schema, written: Record<string, Value>): Promise<Configured> {
    return await this.validated(type, schema, written);
  }

  /** For a check, which configures no provider to ask: a create planned from the schema alone. */
  async check(type: string, schema: Schema, written: Record<string, Value>): Promise<ResourcePlan> {
    const { config, sensitive } = await this.validated(type, schema, written);
    const { after } = planFromSchema(schema, { prior: null, proposed: withDefaults(config, schema), config });

    return { after, replace: false, config, sensitive };
  }

  private async validated(type: string, schema: Schema, written: Record<string, Value>, ignoring?: Ignoring): Promise<Configured> {
    const given = conformed(type, schema, written);
    const kept = ignoring ? keepPrior(plainOf(given), sensitiveAmong(given), ignoring.prior, ignoring.paths) : { config: plainOf(given), sensitive: sensitiveAmong(given) };
    // After keepPrior, so an attribute made from an ignored one follows the mark it keeps.
    const { config } = kept;
    const sensitive = marksOf(schema, valuesOf(schema, kept));
    await hidingReason(type, [{ sensitive, values: [config] }], () => this.limit.run(() => this.providers.validate(type, config)));

    return { config, sensitive };
  }

  private async create(
    provider: ConfiguredProvider,
    type: string,
    schema: Schema,
    config: Record<string, unknown>,
    sensitive: AttributePath[]
  ): Promise<Omit<ResourcePlan, 'sensitive'>> {
    const { after } = await this.ask(provider, type, schema, { prior: null, proposed: withDefaults(config, schema), config }, sensitive);

    return { after, replace: false, config };
  }

  /** `priorSensitive` is what the prior holds sensitive, which the provider is sent too. */
  private async ask(
    provider: ConfiguredProvider,
    type: string,
    schema: Schema,
    request: PlanRequest,
    sensitive: AttributePath[],
    priorSensitive: AttributePath[] = []
  ): Promise<PlannedChange> {
    const sent = [
      { sensitive, values: [request.proposed, request.config] },
      { sensitive: priorSensitive, values: [request.prior ?? {}] },
    ];
    const change: unknown = await hidingReason(type, sent, () => this.limit.run(() => provider.plan(type, request)));
    const parts = partsIn(type, 'planned', change);
    const { replace } = answerOf(type, 'planned', { replace: parts.replace }).values;
    if (!isAttributePaths(replace)) throw new ExpectedError(`${type} planned a replace that is no list of paths, which is a bug in the provider`);
    const after = plainOf(heldBy(type, 'planned', schema, answerOf(type, 'planned', parts.after)));
    checkPlanned(type, schema, request.config, after, sensitive);

    return { after, replace };
  }
}
