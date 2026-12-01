import type { OpenRequest, ProviderKit, StateStore } from '@clay/provider';

import { S3Store } from './S3Store';

/** A region is part of a host name. */
const REGION = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function bucketOf({ values, refuse }: OpenRequest): string {
  const bucket = values.bucket as string;
  if (bucket.includes('/')) refuse('bucket', `is "${bucket}", and a bucket name holds no "/"`);

  return bucket;
}

/** The environment's region, as the AWS CLI reads it. An empty variable counts as unset. */
function regionFrom(env: OpenRequest['env']): string {
  const name = ['AWS_REGION', 'AWS_DEFAULT_REGION'].find((variable) => env[variable] !== undefined && env[variable] !== '');
  if (name === undefined) throw new Error('the S3 state store needs "region" in the backend block, or AWS_REGION or AWS_DEFAULT_REGION in the environment');

  const region = env[name]!;
  if (!REGION.test(region)) throw new Error(`${name} is "${region}", which is no region`);

  return region;
}

function regionOf({ values, env, refuse }: OpenRequest): string {
  if (values.region === undefined) return regionFrom(env);

  const region = values.region as string;
  if (!REGION.test(region)) refuse('region', `is "${region}", which is no region`);

  return region;
}

export const s3Store = (kit: ProviderKit): StateStore => ({
  settings: {
    bucket: { type: 'text', required: true },
    region: { type: 'text' },
    endpoint: { type: 'url' },
    use_path_style: { type: 'flag', default: false },
  },
  secrets: {
    access_key: 'AWS_ACCESS_KEY_ID, a profile or a role',
    secret_key: 'AWS_SECRET_ACCESS_KEY, a profile or a role',
    token: 'AWS_SESSION_TOKEN, a profile or a role',
  },

  open(request) {
    const { endpoint, use_path_style: pathStyle } = request.values;
    const settings = {
      bucket: bucketOf(request),
      region: regionOf(request),
      endpoint: endpoint === undefined ? undefined : new URL(endpoint as string),
      pathStyle: pathStyle as boolean,
    };

    return new S3Store(settings, kit.NoAnswer);
  },
});
