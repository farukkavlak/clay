import { DataBlock } from '../ast';
import { Block } from '../body';
import { attributesIn } from './attributes';
import { metaArgumentsOf } from './metaArguments';
import { providerChoiceOf } from './providerChoice';

export function decodeData(block: Block, [dataSourceType, name]: string[]): DataBlock {
  const [meta, { provider, ...attributes }] = metaArgumentsOf(block, attributesIn(block.body));

  return {
    type: 'Data',
    dataSourceType,
    name,
    ...meta,
    ...(provider && { provider: providerChoiceOf(provider) }),
    attributes,
    position: block.position,
  };
}
