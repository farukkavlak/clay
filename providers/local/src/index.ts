import type { ProviderPackage } from '@clay/provider';

import { LocalProvider } from './LocalProvider';

export const localProvider: ProviderPackage = (kit, place) => new LocalProvider(kit, place);

export { LocalExecProvisioner } from './provisioners/LocalExecProvisioner';
