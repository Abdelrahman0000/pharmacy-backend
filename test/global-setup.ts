import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from 'dotenv';

export default function globalSetup() {
  config({ path: resolve(process.cwd(), '.env.test') });

  const testDatabaseUrl = process.env.TEST_DATABASE_URL;

  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL is required. Set it in .env.test.');
  }

  let databaseName: string;

  try {
    databaseName = decodeURIComponent(
      new URL(testDatabaseUrl).pathname.slice(1),
    );
  } catch {
    throw new Error('TEST_DATABASE_URL is invalid.');
  }

  if (databaseName !== 'pharmacy_test_db') {
    throw new Error('E2E tests can only run against pharmacy_test_db.');
  }

  if (process.env.SKIP_MIGRATE === '1') {
    return;
  }

  execSync('npx prisma migrate deploy --config prisma7.config.ts', {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
    },
  });
}
