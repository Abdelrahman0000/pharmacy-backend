const REQUIRED_VARIABLES = [
  'DATABASE_URL',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'DELIVERY_OTP_SECRET',
  'BREVO_API_KEY',
  'MAIL_FROM',
] as const;

const PRODUCTION_REQUIRED_VARIABLES = ['FRONTEND_URL'] as const;

export type EnvironmentSource = Record<string, string | undefined>;

export function isProduction(source: EnvironmentSource): boolean {
  return source.NODE_ENV === 'production';
}

export function missingEnvironmentVariables(
  source: EnvironmentSource,
): string[] {
  const required = isProduction(source)
    ? [...REQUIRED_VARIABLES, ...PRODUCTION_REQUIRED_VARIABLES]
    : [...REQUIRED_VARIABLES];

  return required.filter((name) => {
    const value = source[name];

    return typeof value !== 'string' || value.trim().length === 0;
  });
}

export function validateEnvironment(
  source: EnvironmentSource,
): EnvironmentSource {
  const missing = missingEnvironmentVariables(source);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}`,
    );
  }

  return source;
}
