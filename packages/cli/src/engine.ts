import { ConfigFiles, Orchestrator } from '@clay/orchestrator';
import { kit, RunPlace } from '@clay/provider';
import { LocalExecProvisioner, localProvider } from '@clay/provider-local';
import { StateManager } from '@clay/state';

import { PackagedProvider, registerPackaged } from './providerPackages';

/** `workspace` is what `clay.workspace` reads; a check, which holds for every workspace, is given none. */
export function newOrchestrator(files: ConfigFiles, manager: StateManager, workspace: string | undefined, packaged: PackagedProvider[], place: RunPlace): Orchestrator {
  const orchestrator = Orchestrator.create(manager, files, workspace);
  orchestrator.registerProvider(() => localProvider(kit, place));
  for (const provider of packaged) registerPackaged(orchestrator, provider, place);
  orchestrator.registerProvisioner(new LocalExecProvisioner(place.root));

  return orchestrator;
}
