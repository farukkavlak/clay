import type { ProviderKit } from '@clay/provider';

import { certificatesIn, clientCertificate, trusted } from '@clay/http';
import type { ClientCertificate, Tls } from '@clay/http';

import { refusing } from './refusing';

const NAMES = ['ca_certificate_pem', 'client_certificate_pem', 'client_key_pem'] as const;

/** What a request waits for where a certificate is not known until apply. */
export type TlsSettings = Tls | 'later';

const settingOf = (name: string) => `provider "http" "${name}"`;

const isSet = (value: unknown) => value !== undefined && value !== null;

const isHttps = (text: unknown) => typeof text === 'string' && URL.canParse(text) && new URL(text).protocol === 'https:';

/** A setting for TLS with no https address to use it on is a mistake in the address or the setting. */
function checkUsed({ isUnknown, Refusal }: ProviderKit, config: Record<string, unknown>): void {
  const addresses = [config.url, config.oauth_token_url];
  if (addresses.some((address) => isUnknown(address) || isHttps(address))) return;

  const set = NAMES.find((name) => isSet(config[name]));
  if (set !== undefined) throw new Refusal(`${settingOf(set)} is set, and neither "url" nor "oauth_token_url" is https, so it would never be used`);
}

const isPem = (value: unknown) => typeof value !== 'string' || value.includes('-----BEGIN ');

/** A file name given where its text goes holds no PEM line. The value is not shown, as a key is secret. */
function checkPem({ Refusal }: ProviderKit, config: Record<string, unknown>): void {
  const named = NAMES.find((name) => !isPem(config[name]));
  if (named !== undefined) throw new Refusal(`${settingOf(named)} holds no PEM text; give the text itself, which file() reads from a file`);
}

/** Each is checked where both are known; the certificates are read by `tlsIn`. */
export function checkTls(kit: ProviderKit, config: Record<string, unknown>): void {
  checkUsed(kit, config);
  checkPem(kit, config);
  const { client_certificate_pem: cert, client_key_pem: key } = config;
  if (kit.isUnknown(cert) || kit.isUnknown(key) || isSet(cert) === isSet(key)) return;

  const [set, unset] = isSet(cert) ? ['client_certificate_pem', 'client_key_pem'] : ['client_key_pem', 'client_certificate_pem'];
  throw new kit.Refusal(`${settingOf(set)} is set and "${unset}" is not; a client certificate is sent only with its key`);
}

function clientOf({ Refusal }: ProviderKit, cert: string, key: string): ClientCertificate {
  const named = { cert: settingOf('client_certificate_pem'), key: settingOf('client_key_pem') };
  // A refusal may quote a block's label from the certificate, never a part of the key.
  return clientCertificate(cert, key, named, (message, cause) => new Refusal(message, { quotes: ['client_certificate_pem'], cause }));
}

/** Read as the provider is configured, so a wrong certificate is refused at the block before any request. The CAs given replace the ones Node and the system trust. */
export function tlsIn(kit: ProviderKit, config: Record<string, unknown>): TlsSettings {
  checkTls(kit, config);
  if (NAMES.some((name) => kit.isUnknown(config[name]))) return 'later';

  const { ca_certificate_pem: ca, client_certificate_pem: cert, client_key_pem: key } = config;
  const client = typeof cert === 'string' && typeof key === 'string' ? { client: clientOf(kit, cert, key) } : {};
  if (typeof ca !== 'string') return { ca: trusted(), untrusted: `; give the CA that signed its certificate in ${settingOf('ca_certificate_pem')}`, ...client };

  const list = certificatesIn(ca, refusing(kit, settingOf('ca_certificate_pem'), ['ca_certificate_pem']));
  return { ca: () => list, untrusted: `; the CA that signed it is not in ${settingOf('ca_certificate_pem')}`, ...client };
}
