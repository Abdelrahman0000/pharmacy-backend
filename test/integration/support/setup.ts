import { applyTestDatabaseUrl } from './test-environment.js';

applyTestDatabaseUrl();

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'integration-test-secret';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? '1h';
process.env.DELIVERY_OTP_SECRET = process.env.DELIVERY_OTP_SECRET ?? 'integration-otp-secret';
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY ?? 're_integration_test_key';
process.env.FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:3001';
