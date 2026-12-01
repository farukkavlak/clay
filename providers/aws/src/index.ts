import type { StoresPackage } from '@clay/provider';

import { s3Store } from './s3';

export const stores: StoresPackage = (kit) => ({ s3: s3Store(kit) });
