import { resolve } from 'node:path';
import { config } from 'dotenv';

import {
  assertLocalTestDatabase,
  REQUIRED_TEST_DATABASE,
} from './database-target.js';

export const TEST_ENV_FILE = '.env.test';

export type TestEnvironmentOptions = {
  envPath?: string;
  env?: NodeJS.ProcessEnv;
};

export function loadTestEnvironment(
  options: TestEnvironmentOptions = {},
): NodeJS.ProcessEnv {
  const env = options.env ?? process.env;
  const envPath = options.envPath ?? resolve(process.cwd(), TEST_ENV_FILE);

  config({ path: envPath, processEnv: env, quiet: true });

  return env;
}

export function resolveTestDatabaseUrl(
  options: TestEnvironmentOptions = {},
): string {
  const env = loadTestEnvironment(options);
  const rawUrl = env.TEST_DATABASE_URL?.trim();

  if (!rawUrl) {
    throw new Error(
      `TEST_DATABASE_URL is not set. Export it, or declare it in ${TEST_ENV_FILE} at the repository root. Test suites only run against ${REQUIRED_TEST_DATABASE} on localhost.`,
    );
  }

  return rawUrl;
}

export function applyTestDatabaseUrl(
  options: TestEnvironmentOptions = {},
): string {
  const env = options.env ?? process.env;
  const rawUrl = resolveTestDatabaseUrl(options);

  assertLocalTestDatabase(rawUrl);

  env.TEST_DATABASE_URL = rawUrl;
  env.DATABASE_URL = rawUrl;

  return rawUrl;
}
