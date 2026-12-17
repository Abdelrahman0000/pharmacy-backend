/**
 * Brings the test database up to date before the e2e suite runs.
 *
 * `prisma migrate deploy` only touches TEST_DATABASE_URL, never the development
 * database. Set SKIP_MIGRATE=1 to run against a database that was already
 * pushed from the schema (handy on a throwaway local database).
 */
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

import { config } from 'dotenv';

export default function globalSetup() {
  config({ path: resolve(process.cwd(), '.env.test') });

  const url = process.env.TEST_DATABASE_URL;

  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is required for the e2e suite. Set it in .env.test.',
    );
  }

  if (process.env.SKIP_MIGRATE === '1') {
    return;
  }

  execSync('npx prisma migrate deploy --config prisma7.config.ts', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url },
  });
}
