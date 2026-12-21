import { describe, expect, it } from 'vitest';

import { missingEnvironmentVariables, validateEnvironment } from './environment.js';

const COMPLETE = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/pharmacy',
  JWT_SECRET: 'a-long-random-secret',
  JWT_EXPIRES_IN: '1h',
  DELIVERY_OTP_SECRET: 'another-long-random-secret',
  BREVO_API_KEY: 'xkeysib-test',
  MAIL_FROM: 'Pharmora <no-reply@example.com>',
  FRONTEND_URL: 'https://pharmacy.example.com',
};

describe('validateEnvironment', () => {
  it('accepts a complete configuration', () => {
    expect(() => validateEnvironment(COMPLETE)).not.toThrow();
  });

  it('names every missing variable', () => {
    expect(missingEnvironmentVariables({ NODE_ENV: 'development' })).toEqual([
      'DATABASE_URL',
      'JWT_SECRET',
      'JWT_EXPIRES_IN',
      'DELIVERY_OTP_SECRET',
      'BREVO_API_KEY',
      'MAIL_FROM',
    ]);
  });

  it('treats blank values as missing', () => {
    expect(
      missingEnvironmentVariables({ ...COMPLETE, JWT_SECRET: '   ' }),
    ).toEqual(['JWT_SECRET']);
  });

  it('requires the frontend origin in production', () => {
    const { FRONTEND_URL: _omitted, ...withoutFrontend } = COMPLETE;

    expect(
      missingEnvironmentVariables({ ...withoutFrontend, NODE_ENV: 'production' }),
    ).toEqual(['FRONTEND_URL']);
    expect(() =>
      validateEnvironment({ ...withoutFrontend, NODE_ENV: 'production' }),
    ).toThrow('Missing required environment variables: FRONTEND_URL');
  });

  it('allows a missing frontend origin outside production', () => {
    const { FRONTEND_URL: _omitted, ...withoutFrontend } = COMPLETE;

    expect(
      missingEnvironmentVariables({ ...withoutFrontend, NODE_ENV: 'development' }),
    ).toEqual([]);
  });
});
