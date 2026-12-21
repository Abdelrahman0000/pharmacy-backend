import { describe, expect, it, vi } from 'vitest';

import { securityHeaders } from './security-headers.js';

function run(production: boolean) {
  const headers: Record<string, string> = {};
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  };
  const next = vi.fn();

  securityHeaders({ production })(
    {} as never,
    response as never,
    next,
  );

  return { headers, next };
}

describe('securityHeaders', () => {
  it('sets the baseline headers and continues the chain', () => {
    const { headers, next } = run(false);

    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(headers['Strict-Transport-Security']).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('adds transport security in production', () => {
    const { headers } = run(true);

    expect(headers['Strict-Transport-Security']).toContain('max-age=31536000');
  });
});
