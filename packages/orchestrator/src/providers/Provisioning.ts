import { AttributePath } from '@clay/provider';
import { askOutside, DestroyProvisioner, ExpectedError, OutsideError } from '@clay/core';
import { ProvisionerBlock } from '@clay/parser';

import { conformed, writtenAt } from '../values/conformValues';
import { Context } from '../keys';
import { HiddenReason, hidingReason, sendsSensitive } from './providerResult';
import { Limit } from './Limit';
import { marksOf } from '../values/schemaMarks';
import { plainOf, Value } from '../values/Value';
import { ProvisionerRegistry } from './ProvisionerRegistry';
import { withPlace } from '../place';

/** What a provisioner is given, as it receives it, and the steps to each sensitive part. */
export interface ProvisionerConfig {
  config: Record<string, unknown>;
  sensitive: AttributePath[];
}

/** As state keeps one run before a destroy, left out where it says nothing beside the default. */
export function keptFor(provisioner: ProvisionerBlock, { config, sensitive }: ProvisionerConfig): DestroyProvisioner {
  return {
    type: provisioner.provisionerType.value,
    config,
    ...(sensitive.length > 0 && { sensitive }),
    ...(provisioner.onFailure === 'continue' && { onFailure: 'continue' as const }),
  };
}

/** A provisioner that ran and failed, as against a value refused before it runs. */
export class ProvisionerFailed extends ExpectedError {}

/** Checks what a provisioner block gives, at plan with what is known and at apply with every value, and runs it on an object once it is made. */
export class Provisioning {
  constructor(
    private readonly provisioners: ProvisionerRegistry,
    private readonly limit: Limit
  ) {}

  /** `declaration` names the resource block it is written in. A problem is placed where it is written. */
  async check(provisioner: ProvisionerBlock, given: Record<string, Value>, declaration: string, at: Context): Promise<ProvisionerConfig> {
    const type = provisioner.provisionerType.value;
    try {
      const schema = await this.limit.run(() => this.provisioners.schema(type));
      const values = conformed(type, schema, given);
      const config = plainOf(values);
      const sensitive = marksOf(schema, values);
      await this.limit.run(() => hidingReason(type, [{ sensitive, values: [config] }], () => this.provisioners.validate(type, config)));
      return { config, sensitive };
    } catch (error) {
      throw withPlace(error, writtenAt(error, provisioner), declaration, at);
    }
  }

  /** What it prints and why it failed are hidden where a value given is sensitive, since either may hold it. */
  async run(type: string, { config, sensitive }: ProvisionerConfig, print: (line: string) => void): Promise<void> {
    const provisioner = this.provisioners.get(type);
    const sent = [{ sensitive, values: [config] }];
    const hidden = sendsSensitive(sent);

    try {
      await hidingReason(
        type,
        sent,
        () =>
          this.limit.run(async () => {
            if (hidden) print('a value given to it is sensitive, so what it prints is not shown');
            await askOutside(() => provisioner.run(config, hidden ? () => {} : print));
          }),
        'to run'
      );
    } catch (error) {
      // The message says which step failed; a hidden reason says so itself.
      if (error instanceof HiddenReason) throw new ProvisionerFailed(error.message, { cause: error });
      if (error instanceof OutsideError) throw new ProvisionerFailed(`${type} failed: ${error.message}`, { cause: error });

      throw error;
    }
  }
}
