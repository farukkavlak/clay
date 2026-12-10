import { ModuleBlock } from '../ast';
import { Block } from '../body';
import { attributesIn } from './attributes';
import { metaArgumentsOf } from './metaArguments';
import { providerPassesOf } from './providerChoice';

export function decodeModule(block: Block, [name]: string[]): ModuleBlock {
  const [meta, { providers, ...attributes }] = metaArgumentsOf(block, attributesIn(block.body));

  return {
    type: 'Module',
    name,
    ...meta,
    ...(providers && { providers: providerPassesOf(providers) }),
    attributes,
    position: block.position,
  };
}
