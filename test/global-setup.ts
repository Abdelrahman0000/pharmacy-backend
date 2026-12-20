import { execSync } from 'node:child_process';

import { describeDatabaseTarget } from './integration/support/database-target.js';
import { applyTestDatabaseUrl } from './integration/support/test-environment.js';

export default function globalSetup() {
  const testDatabaseUrl = applyTestDatabaseUrl();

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
