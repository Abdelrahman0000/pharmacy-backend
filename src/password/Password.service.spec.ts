import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PasswordService } from './Password.service.js';

type SentEmail = { from: string; to: string; subject: string; html: string };

function buildService(overrides: Record<string, string | undefined> = {}) {
  const config = new ConfigService({
    RESEND_API_KEY: 're_test_key',
    FRONTEND_URL: 'https://pharmacy.example.com',
    ...overrides,
  });
  const service = new PasswordService(config);
  const send = vi.fn<(email: SentEmail) => Promise<{ data: { id: string }; error: null }>>(
    async () => ({ data: { id: 'email-id' }, error: null }),
  );

  (service as unknown as { resend: { emails: { send: typeof send } } }).resend = {
    emails: { send },
  };

  return { service, send };
}

describe('PasswordService', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses to construct without an API key', () => {
    vi.stubEnv('RESEND_API_KEY', '');

    expect(() => new PasswordService(new ConfigService({}))).toThrow(
      'RESEND_API_KEY is not configured',
    );
  });

  it('sends the reset link with the encoded token', async () => {
    const { service, send } = buildService();

    await service.sendPasswordResetEmail('customer@example.com', 'reset+/token');

    const payload = send.mock.calls[0][0];
    expect(payload.to).toBe('customer@example.com');
    expect(payload.subject).toBe('Reset your password');
    expect(payload.html).toContain(
      'https://pharmacy.example.com/update-password?token=reset%2B%2Ftoken',
    );
    expect(payload.html).toContain('30 minutes');
  });

  it('requires a frontend url to build the reset link', async () => {
    vi.stubEnv('FRONTEND_URL', '');
    const { service } = buildService({ FRONTEND_URL: '' });

    await expect(
      service.sendPasswordResetEmail('customer@example.com', 'token'),
    ).rejects.toThrow('FRONTEND_URL is not configured');
  });

  it('surfaces a provider failure as a server error', async () => {
    const { service, send } = buildService();
    send.mockResolvedValueOnce({ data: { id: '' }, error: { message: 'boom' } } as never);

    await expect(
      service.sendPasswordResetEmail('customer@example.com', 'token'),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});
