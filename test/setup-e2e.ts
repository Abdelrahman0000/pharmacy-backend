import { resolve } from 'node:path';
import { config } from 'dotenv';

import { assertLocalTestDatabase } from './integration/support/database-target.js';

config({
  path: resolve(process.cwd(), '.env.test'),
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

assertLocalTestDatabase(testDatabaseUrl);

process.env.DATABASE_URL = testDatabaseUrl;
process.env.NODE_ENV = 'test';

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required to boot the application for E2E tests.');
}

process.env.JWT_EXPIRES_IN ??= '1h';
process.env.DELIVERY_OTP_SECRET ??= 'e2e-delivery-otp-secret';
process.env.FRONTEND_URL ??= 'http://localhost:3001';
