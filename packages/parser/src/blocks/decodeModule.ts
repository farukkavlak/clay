import { ModuleBlock } from '../ast';
import { Block } from '../body';
import { attributesIn, namesIn } from './attributes';
import { metaArgumentsOf } from './metaArguments';
import { providerPassesOf } from './providerChoice';

export function decodeModule(block: Block, [name]: string[]): ModuleBlock {
  const names = namesIn(block.body);
  const [meta, { providers, ...attributes }] = metaArgumentsOf(block, attributesIn(block.body), names);

  return {
    type: 'Module',
    name,
    ...meta,
    ...(providers && { providers: providerPassesOf(providers) }),
    attributes,
    names,
    position: block.position,
  };
}
