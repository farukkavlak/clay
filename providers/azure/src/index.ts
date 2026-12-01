import type { StoresPackage } from '@clay/provider';

import { blobStore } from './blob';

export const stores: StoresPackage = (kit) => ({ blob: blobStore(kit) });
