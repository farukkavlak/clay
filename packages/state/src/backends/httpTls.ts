import { ExpectedError } from '@clay/core';
import { ClientCertificate, clientCertificate, readCertificates, Roots } from '@clay/http';
import path from 'node:path';

import { Environment, Settings, variable } from './settings';

export const CLIENT_CERTIFICATE = 'CLAY_HTTP_CLIENT_CERTIFICATE';
export const CLIENT_KEY = 'CLAY_HTTP_CLIENT_KEY';

/** The CAs a file holds, with the name it was given by, which `init` remembers. */
export interface CaFile {
  readonly name: string;
  readonly roots: Roots;
}

const readCa = (settings: Settings, name: string, file: string): string[] =>
  readCertificates(file, (problem) => settings.cannotUse(`ca_certificate of backend "http" is "${name}", and ${file} ${problem}`, 'ca_certificate'));

/** Read at the first https request of each command, so a CA that changes needs no `clay init`, and one gone stops no `init` that moves off it. */
export function caFrom(settings: Settings, workingDir: string): CaFile | undefined {
  const name = settings.text('ca_certificate');
  if (name === undefined) return undefined;

  let list: string[] | undefined;
  return { name, roots: () => (list ??= readCa(settings, name, path.resolve(workingDir, name))) };
}

export function clientFrom(env: Environment): ClientCertificate | undefined {
  const cert = variable(env, CLIENT_CERTIFICATE);
  const key = variable(env, CLIENT_KEY);
  if (cert === undefined && key === undefined) return undefined;
  if (cert === undefined || key === undefined) {
    const [set, unset] = cert === undefined ? [CLIENT_KEY, CLIENT_CERTIFICATE] : [CLIENT_CERTIFICATE, CLIENT_KEY];
    throw new ExpectedError(`${set} is set and ${unset} is not; a client certificate is sent only with its key`);
  }

  return clientCertificate(cert, key, { cert: CLIENT_CERTIFICATE, key: CLIENT_KEY }, (message, cause) => new ExpectedError(message, { cause }));
}
