import { HandlerProvider } from '@clay/provider';
import type { DataSourceHandler, ProviderKit, ResourceHandler, RunPlace } from '@clay/provider';

import { LocalFileDataSource } from './dataSources/LocalFileDataSource';
import { CommandExecResource } from './resources/CommandExecResource';
import { LocalFileResource } from './resources/LocalFileResource';
import { NullResource } from './resources/NullResource';
import { RandomStringResource } from './resources/RandomStringResource';

export class LocalProvider extends HandlerProvider {
  readonly name = 'local';

  constructor(kit: ProviderKit, { root }: RunPlace) {
    super(
      new Map<string, ResourceHandler>([
        ['local_file', new LocalFileResource(kit, root)],
        ['random_string', new RandomStringResource(kit)],
        ['null_resource', new NullResource(kit)],
        ['command_exec', new CommandExecResource(kit, root)],
      ]),
      new Map<string, DataSourceHandler>([['local_file', new LocalFileDataSource(kit, root)]])
    );
  }
}
