import type { ProviderKit } from '@clay/provider';

import { certificatesIn, clientCertificate, trusted } from '@clay/http';
import type { ClientCertificate, Tls } from '@clay/http';

import { refusing } from './refusing';
import type { Naming } from './retrySettings';

const NAMES = ['ca_certificate_pem', 'client_certificate_pem', 'client_key_pem'] as const;

/** What a request waits for where a certificate is not known until apply. */
export type TlsSettings = Tls | 'later';

/** Where the settings are: how a message names one, and the settings that hold the addresses they are used for. */
export interface TlsPlace {
  readonly named: Naming;
  readonly addresses: readonly string[];
}

const isSet = (value: unknown) => value !== undefined && value !== null;

const isHttps = (text: unknown) => typeof text === 'string' && URL.canParse(text) && new URL(text).protocol === 'https:';

/** A setting for TLS with no https address to use it on is a mistake in the address or the setting. */
function checkUsed({ isUnknown, Refusal }: ProviderKit, config: Record<string, unknown>, { named, addresses }: TlsPlace): void {
  if (addresses.some((name) => isUnknown(config[name]) || isHttps(config[name]))) return;

  const set = NAMES.find((name) => isSet(config[name]));
  const quoted = addresses.map((name) => `"${name}"`);
  const none = quoted.length === 1 ? `${quoted[0]} is not` : `neither ${quoted.join(' nor ')} is`;
  if (set !== undefined) throw new Refusal(`${named(set)} is set, and ${none} https, so it would never be used`);
}

const isPem = (value: unknown) => typeof value !== 'string' || value.includes('-----BEGIN ');

/** A file name given where its text goes holds no PEM line. The value is not shown, as a key is secret. */
function checkPem({ Refusal }: ProviderKit, config: Record<string, unknown>, named: Naming): void {
  const odd = NAMES.find((name) => !isPem(config[name]));
  if (odd !== undefined) throw new Refusal(`${named(odd)} holds no PEM text; give the text itself, which file() reads from a file`);
}

/** Each is checked where both are known; the certificates are read by `knownTls`. */
export function checkTls(kit: ProviderKit, config: Record<string, unknown>, place: TlsPlace): void {
  checkUsed(kit, config, place);
  checkPem(kit, config, place.named);
  const { client_certificate_pem: cert, client_key_pem: key } = config;
  if (kit.isUnknown(cert) || kit.isUnknown(key) || isSet(cert) === isSet(key)) return;

  const [set, unset] = isSet(cert) ? ['client_certificate_pem', 'client_key_pem'] : ['client_key_pem', 'client_certificate_pem'];
  throw new kit.Refusal(`${place.named(set)} is set and "${unset}" is not; a client certificate is sent only with its key`);
}

function clientOf({ Refusal }: ProviderKit, cert: string, key: string, named: Naming): ClientCertificate {
  const names = { cert: named('client_certificate_pem'), key: named('client_key_pem') };
  // A refusal may quote a block's label from the certificate, never a part of the key.
  return clientCertificate(cert, key, names, (message, cause) => new Refusal(message, { quotes: ['client_certificate_pem'], cause }));
}

/** Where every value is known. The certificates are read here, so a wrong one is refused before any request. The CAs given replace the ones Node and the system trust. */
export function knownTls(kit: ProviderKit, config: Record<string, unknown>, place: TlsPlace): Tls {
  checkTls(kit, config, place);
  const { named } = place;
  const { ca_certificate_pem: ca, client_certificate_pem: cert, client_key_pem: key } = config;
  const client = typeof cert === 'string' && typeof key === 'string' ? { client: clientOf(kit, cert, key, named) } : {};
  if (typeof ca !== 'string') return { ca: trusted(), untrusted: `; give the CA that signed its certificate in ${named('ca_certificate_pem')}`, ...client };

  const list = certificatesIn(ca, refusing(kit, named('ca_certificate_pem'), ['ca_certificate_pem']));
  return { ca: () => list, untrusted: `; the CA that signed it is not in ${named('ca_certificate_pem')}`, ...client };
}

/** As `knownTls`, where a value may not be known yet; the ones known are checked all the same. */
export function tlsIn(kit: ProviderKit, config: Record<string, unknown>, place: TlsPlace): TlsSettings {
  if (!NAMES.some((name) => kit.isUnknown(config[name]))) return knownTls(kit, config, place);

  checkTls(kit, config, place);
  return 'later';
}
