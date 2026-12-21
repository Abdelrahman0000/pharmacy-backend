import { describe, expect, it, vi } from 'vitest';

import { allowedOrigins, buildCorsOptions, normalizeOrigin } from './cors.js';

function resolveOrigin(options: ReturnType<typeof buildCorsOptions>, origin?: string) {
  const callback = vi.fn();
  const handler = options.origin as (
    origin: string | undefined,
    callback: (error: Error | null, allow?: boolean) => void,
  ) => void;

  handler(origin, callback);

  return callback.mock.calls[0][1] as boolean;
}

describe('allowedOrigins', () => {
  it('reads a comma separated list and normalises it', () => {
    expect(
      allowedOrigins({
        FRONTEND_URL: ' https://pharmacy.example.com/ , https://admin.example.com ',
      }),
    ).toEqual(['https://pharmacy.example.com', 'https://admin.example.com']);
  });

  it('falls back to the development origins outside production', () => {
    expect(allowedOrigins({ NODE_ENV: 'development' })).toContain(
      'http://localhost:5173',
    );
  });

  it('never falls back to every origin in production', () => {
    expect(allowedOrigins({ NODE_ENV: 'production' })).toEqual([]);
  });

  it('normalises trailing slashes', () => {
    expect(normalizeOrigin('https://pharmacy.example.com///')).toBe(
      'https://pharmacy.example.com',
    );
  });
});

describe('buildCorsOptions', () => {
  const options = buildCorsOptions({
    FRONTEND_URL: 'https://pharmacy.example.com',
    NODE_ENV: 'production',
  });

  it('allows a configured origin', () => {
    expect(resolveOrigin(options, 'https://pharmacy.example.com')).toBe(true);
  });

  it('allows a configured origin with a trailing slash', () => {
    expect(resolveOrigin(options, 'https://pharmacy.example.com/')).toBe(true);
  });

  it('rejects an origin that is not configured', () => {
    expect(resolveOrigin(options, 'https://attacker.example.com')).toBe(false);
  });

  it('allows requests without an origin header', () => {
    expect(resolveOrigin(options, undefined)).toBe(true);
  });

  it('keeps credentials and the idempotency header enabled', () => {
    expect(options.credentials).toBe(true);
    expect(options.allowedHeaders).toContain('Idempotency-Key');
  });
});
