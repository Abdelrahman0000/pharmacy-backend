import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from 'dotenv';

import {
  assertLocalTestDatabase,
  describeDatabaseTarget,
} from './integration/support/database-target.js';

export default function globalSetup() {
  config({ path: resolve(process.cwd(), '.env.test') });

  const testDatabaseUrl = process.env.TEST_DATABASE_URL;

  assertLocalTestDatabase(testDatabaseUrl);

  process.env.DATABASE_URL = testDatabaseUrl;

  execSync('npx prisma migrate deploy --config prisma7.config.ts', {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
    },
  });

  console.log(
    `E2E database ready at ${describeDatabaseTarget(testDatabaseUrl)}`,
  );
}
