import { isBuiltin } from 'node:module';

import { AttributeValue, NamedPackage } from '../ast';
import { checkConstant } from '../checkConstant';
import { ConfigError } from '../ConfigError';

const PACKAGES = 'providers maps a provider to its npm package, as in providers = { cloud = "clay-provider-cloud" }';

/** As npm names one, with its scope where it has one. */
const PACKAGE_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

/** Whether a package may be loaded by `name`, which is no path and no module of Node. */
export const isPackageName = (name: string) => PACKAGE_NAME.test(name) && !isBuiltin(name);

function packageOf(value: AttributeValue): string {
  if (value.type !== 'String') throw new ConfigError(PACKAGES, value.position);
  if (!PACKAGE_NAME.test(value.value)) throw new ConfigError(`"${value.value}" is not the name of an npm package`, value.position);
  if (isBuiltin(value.value)) throw new ConfigError(`"${value.value}" is a module of Node, not an npm package`, value.position);

  return value.value;
}

/** Read before anything has a value, since a package says which types there are. */
export function providerPackagesOf(value: AttributeValue): NamedPackage[] {
  checkConstant(value, 'providers of clay');
  if (value.type !== 'Map') throw new ConfigError(PACKAGES, value.position);

  return Object.entries(value.value).map(([provider, written]) => {
    const { position, quoted } = value.keys[provider];
    if (quoted) throw new ConfigError('providers names each provider without quotes', position);

    return { provider: { value: provider, position }, package: { value: packageOf(written), position: written.position } };
  });
}
