import { DataBlock } from '../ast';
import { Block } from '../body';
import { attributesIn, namesIn } from './attributes';
import { metaArgumentsOf } from './metaArguments';
import { providerChoiceOf } from './providerChoice';

export function decodeData(block: Block, [dataSourceType, name]: string[]): DataBlock {
  const names = namesIn(block.body);
  const [meta, { provider, ...attributes }] = metaArgumentsOf(block, attributesIn(block.body), names);

  return {
    type: 'Data',
    dataSourceType,
    name,
    ...meta,
    ...(provider && { provider: providerChoiceOf(provider) }),
    attributes,
    names,
    position: block.position,
  };
}
