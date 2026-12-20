import { applyTestDatabaseUrl } from './test-environment.js';

applyTestDatabaseUrl();

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'integration-test-secret';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? '1h';
process.env.DELIVERY_OTP_SECRET = process.env.DELIVERY_OTP_SECRET ?? 'integration-otp-secret';
process.env.BREVO_API_KEY = process.env.BREVO_API_KEY ?? 'xkeysib-integration-test-key';
process.env.MAIL_FROM = process.env.MAIL_FROM ?? 'Pharmora <no-reply@example.test>';
process.env.FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:3001';
