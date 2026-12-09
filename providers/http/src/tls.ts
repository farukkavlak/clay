import type { ProviderKit, RunPlace } from '@clay/provider';

import { clientCertificate, readCertificates, readText, trusted } from '@clay/http';
import type { ClientCertificate, Refuse, Roots, Tls } from '@clay/http';
import path from 'node:path';

const NAMES = ['ca_certificate', 'client_certificate', 'client_key'] as const;

/** What a request waits for where a file name is not known until apply. */
export type TlsSettings = Tls | 'later';

const settingOf = (name: string) => `provider "http" "${name}"`;

const refusing =
  (named: string): Refuse =>
  (problem) => {
    throw new Error(`${named} ${problem}`);
  };

const isSet = (value: unknown) => value !== undefined && value !== null;

const isHttps = (text: unknown) => typeof text === 'string' && URL.canParse(text) && new URL(text).protocol === 'https:';

/** A setting for TLS with no https address to use it on is a mistake in the address or the setting. */
function checkUsed({ isUnknown }: ProviderKit, config: Record<string, unknown>): void {
  const addresses = [config.url, config.oauth_token_url];
  if (addresses.some((address) => isUnknown(address) || isHttps(address))) return;

  const set = NAMES.find((name) => isSet(config[name]));
  if (set !== undefined) throw new Error(`${settingOf(set)} is set, and neither "url" nor "oauth_token_url" is https, so it would never be used`);
}

/** Each is checked where both are known; the files are read by `tlsIn`. */
export function checkTls(kit: ProviderKit, config: Record<string, unknown>): void {
  checkUsed(kit, config);
  const { client_certificate: cert, client_key: key } = config;
  if (kit.isUnknown(cert) || kit.isUnknown(key) || isSet(cert) === isSet(key)) return;

  const [set, unset] = isSet(cert) ? ['client_certificate', 'client_key'] : ['client_key', 'client_certificate'];
  throw new Error(`${settingOf(set)} is set and "${unset}" is not; a client certificate is sent only with its key`);
}

/** A file is named by its setting and by where it was looked for, as a relative name is read from the root module's directory. */
const fileOf = (name: string, file: string) => `${settingOf(name)} (${file})`;

function caOf(file: string): Roots {
  const list = readCertificates(file, refusing(fileOf('ca_certificate', file)));
  return () => list;
}

function clientOf(certFile: string, keyFile: string): ClientCertificate {
  const named = { cert: fileOf('client_certificate', certFile), key: fileOf('client_key', keyFile) };
  return clientCertificate(readText(certFile, refusing(named.cert)), readText(keyFile, refusing(named.key)), named);
}

/** Read as the provider is configured, so a wrong file is refused at the block before any request. The CA named replaces the ones Node and the system trust. */
export function tlsIn(kit: ProviderKit, { root }: RunPlace, config: Record<string, unknown>): TlsSettings {
  checkTls(kit, config);
  if (NAMES.some((name) => kit.isUnknown(config[name]))) return 'later';

  const { ca_certificate: ca, client_certificate: cert, client_key: key } = config;
  const client = typeof cert === 'string' && typeof key === 'string' ? { client: clientOf(path.resolve(root, cert), path.resolve(root, key)) } : {};
  if (typeof ca !== 'string') return { ca: trusted(), untrusted: `; name the CA that signed its certificate in ${settingOf('ca_certificate')}`, ...client };

  const file = path.resolve(root, ca);
  return { ca: caOf(file), untrusted: `; the CA that signed it is not in ${fileOf('ca_certificate', file)}`, ...client };
}
