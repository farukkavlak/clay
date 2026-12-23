import { ExpectedError } from '@clay/core';
import { basicAuthorization } from '@clay/http';

import { Environment, variable } from './settings';

export const USERNAME = 'CLAY_HTTP_USERNAME';
export const PASSWORD = 'CLAY_HTTP_PASSWORD';

/** The Authorization header of basic auth, from the environment alone: the configuration is checked in. */
export function authorizationFrom(env: Environment): string | undefined {
  return basicAuthorization(variable(env, USERNAME), variable(env, PASSWORD), { username: USERNAME, password: PASSWORD }, (problem) => {
    throw new ExpectedError(problem);
  });
}
