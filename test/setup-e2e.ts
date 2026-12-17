/**
 * Loads .env.test for the e2e suite and points Prisma at the test database.
 * The development database is never used: DATABASE_URL is always derived from
 * TEST_DATABASE_URL.
 */
import { resolve } from 'node:path';

import { config } from 'dotenv';

config({ path: resolve(process.cwd(), '.env.test') });

if (!process.env.TEST_DATABASE_URL) {
  throw new Error(
    'TEST_DATABASE_URL is required for the e2e suite. Set it in .env.test.',
  );
}

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = 'test';
