import { kit } from '@clay/provider';
import { BackendBlock, parseModule } from '@clay/parser';
import { backendFrom, Environment, StoreBackend } from '@clay/state';

import { stores } from '../src';
import { S3Limits, S3Store } from '../src/S3Store';

export interface S3At {
  bucket: string;
  key: string;
  endpoint?: string;
  region?: string;
  pathStyle?: boolean;
}

/** The backend a block on the store gives, as a command builds it, with other limits where a test sets them. */
export function s3Backend({ bucket, key, endpoint, region, pathStyle }: S3At, limits?: S3Limits, env: Environment = {}): StoreBackend {
  const lines = [
    `bucket = "${bucket}"`,
    `key = "${key}"`,
    ...(endpoint === undefined ? [] : [`endpoint = "${endpoint}"`]),
    ...(region === undefined ? [] : [`region = "${region}"`]),
    ...(pathStyle === undefined ? [] : [`use_path_style = ${pathStyle}`]),
  ];
  const [block] = parseModule([{ file: 'main.clay', content: `clay {\n  backend "aws" "s3" {\n    ${lines.join('\n    ')}\n  }\n}` }]) as BackendBlock[];
  const { s3 } = stores(kit);
  const open = () =>
    new S3Store({ bucket, region: region!, endpoint: endpoint === undefined ? undefined : new URL(endpoint), pathStyle: pathStyle ?? false }, kit.NoAnswer, limits);
  const given = limits === undefined ? s3 : { ...s3, open };

  return backendFrom(block, '/project', env, { package: '@clay/provider-aws', stores: { s3: given }, guard: (work) => work() }) as StoreBackend;
}
