import { createPrivateKey, KeyObject, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { ClientCertificate } from './request';

/** Takes the problem and throws it, saying first what the text came from. */
export type Refuse = (problem: string) => never;

/** How a client certificate and its key were given, to name them in a refusal. */
export interface ClientNames {
  readonly cert: string;
  readonly key: string;
}

const BLOCK = /-----BEGIN ([^-]+)-----[\s\S]*?-----END \1-----/g;
const BEGIN = /-----BEGIN /g;

/** An error OpenSSL or the file system gave, which carries a code. */
const codeOf = (error: unknown): string => {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  if (code === undefined) throw error;

  return code;
};

/** Every block is read, as Node would skip one it cannot read and trust the rest. Text between blocks, as openssl prints, is left. */
function certificates(text: string, refuse: Refuse): string[] {
  const blocks = [...text.matchAll(BLOCK)];
  if (blocks.length === 0) refuse('holds no PEM certificate');
  if (blocks.length !== text.match(BEGIN)?.length) refuse('holds a PEM block with no END line');

  return blocks.map(([block, label]) => {
    if (label !== 'CERTIFICATE') refuse(`holds a ${label} block, where only certificates are taken`);
    try {
      new X509Certificate(block);
    } catch (error) {
      refuse(`holds a certificate that cannot be read (${codeOf(error)})`);
    }
    return block;
  });
}

/** What a file holds, as UTF-8. */
export function readText(file: string, refuse: Refuse): string {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    refuse(`cannot be read (${codeOf(error)})`);
  }

  return text;
}

/** The certificates a file holds, each one checked. */
export const readCertificates = (file: string, refuse: Refuse): string[] => certificates(readText(file, refuse), refuse);

/** Clay asks for no passphrase, which a run in CI could not give. */
function keyOf(text: string, named: string): KeyObject {
  if (text.includes('ENCRYPTED')) throw new Error(`${named} holds an encrypted key; Clay asks for no passphrase, so give the key unencrypted`);
  try {
    return createPrivateKey(text);
  } catch (error) {
    throw new Error(`${named} holds no private key Clay can read (${codeOf(error)})`, { cause: error });
  }
}

/** A key that is not the certificate's would fail only at the handshake, as a server refusing the client. */
export function clientCertificate(cert: string, key: string, named: ClientNames): ClientCertificate {
  const [leaf] = certificates(cert, (problem) => {
    throw new Error(`${named.cert} ${problem}`);
  });
  if (!new X509Certificate(leaf).checkPrivateKey(keyOf(key, named.key))) throw new Error(`${named.key} is not the key of the first certificate in ${named.cert}`);

  return { cert, key };
}
