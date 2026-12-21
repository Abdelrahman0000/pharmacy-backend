import { applyTestDatabaseUrl } from './integration/support/test-environment.js';

applyTestDatabaseUrl();

process.env.NODE_ENV = 'test';

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required to boot the application for E2E tests.');
}

process.env.JWT_EXPIRES_IN ??= '1h';
process.env.DELIVERY_OTP_SECRET ??= 'e2e-delivery-otp-secret';
process.env.FRONTEND_URL ??= 'http://localhost:3001';
process.env.BREVO_API_KEY ??= 'xkeysib-e2e-test-key';
process.env.MAIL_FROM ??= 'Pharmora <no-reply@example.test>';
