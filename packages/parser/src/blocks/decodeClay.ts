import { BackendBlock, Label, ProvidersArgument, spellBackend } from '../ast';
import { Attribute, Block, Header } from '../body';
import { checkConstant } from '../checkConstant';
import { ConfigError } from '../ConfigError';
import { attributesIn, namesIn } from './attributes';
import { providerPackagesOf } from './providerPackages';

const TAKES = 'clay takes only a backend block and providers';

/** One label is a type of Clay's own; two are a provider and its store. */
function placeOf(labels: readonly Label[]): Pick<BackendBlock, 'provider' | 'backendType'> {
  const [first, second] = labels;
  return second === undefined ? { backendType: first } : { provider: first, backendType: second };
}

/** What a backend's type takes is checked by whatever builds it, which knows the types. */
export function checkClayHeader({ name, labels, position, open }: Header): void {
  if (name !== 'backend') throw new ConfigError(TAKES, position);
  if (labels.length === 0) throw new ConfigError("Expect backend type string after 'backend'.", open);
  if (labels.length > 2) throw new ConfigError("Expect '{' after backend type.", labels[2].position);
}

export function checkClayArgument({ name, value, position }: Attribute): void {
  if (name !== 'providers') throw new ConfigError(TAKES, position);

  providerPackagesOf(value);
}

/** Read before anything has a value, since the state it names is where values come from. */
export function checkBackendArgument({ name, value }: Attribute, { labels }: Header): void {
  checkConstant(value, `${name} of ${spellBackend(placeOf(labels))}`);
}

/** A statement for each part the block holds, so one written twice across a module is a duplicate like any other. */
export function decodeClay(block: Block): (BackendBlock | ProvidersArgument)[] {
  const backends: BackendBlock[] = [];
  const { providers } = attributesIn(block.body, (inner) =>
    backends.push({ type: 'Backend', ...placeOf(inner.labels), attributes: attributesIn(inner.body), names: namesIn(inner.body), position: inner.position })
  );

  return providers ? [...backends, { type: 'Providers', packages: providerPackagesOf(providers), position: providers.position }] : backends;
}
