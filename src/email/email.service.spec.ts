import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EmailService } from './email.service.js';

type SentEmail = { from: string; to: string; subject: string; html: string };

function buildService(overrides: Record<string, string | undefined> = {}) {
  const config = new ConfigService({
    RESEND_API_KEY: 're_test_key',
    FRONTEND_URL: 'https://pharmacy.example.com',
    ...overrides,
  });
  const service = new EmailService(config);
  const send = vi.fn<(email: SentEmail) => Promise<{ data: { id: string }; error: null }>>(
    async () => ({ data: { id: 'email-id' }, error: null }),
  );

  (service as unknown as { resend: { emails: { send: typeof send } } }).resend = {
    emails: { send },
  };

  return { service, send };
}

describe('EmailService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses to construct without an API key', () => {
    vi.stubEnv('RESEND_API_KEY', '');

    expect(() => new EmailService(new ConfigService({}))).toThrow(
      'RESEND_API_KEY is not configured',
    );
  });

  it('sends the verification link with the encoded token', async () => {
    const { service, send } = buildService();

    await service.sendVerificationEmail('customer@example.com', 'abc+/=123');

    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.to).toBe('customer@example.com');
    expect(payload.subject).toBe('Verify your email address');
    expect(payload.html).toContain(
      'https://pharmacy.example.com/verify-email?token=abc%2B%2F%3D123',
    );
    expect(payload.from).toContain('Pharmacy');
  });

  it('requires a frontend url to build the verification link', async () => {
    vi.stubEnv('FRONTEND_URL', '');
    const { service } = buildService({ FRONTEND_URL: '' });

    await expect(
      service.sendVerificationEmail('customer@example.com', 'token'),
    ).rejects.toThrow('FRONTEND_URL is not configured');
  });

  it('surfaces a provider failure as a server error', async () => {
    const { service, send } = buildService();
    send.mockResolvedValueOnce({ data: { id: '' }, error: { message: 'quota exceeded' } } as never);

    await expect(
      service.sendVerificationEmail('customer@example.com', 'token'),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('sends the delivery OTP with the order number', async () => {
    const { service, send } = buildService();

    await service.sendDeliveryOtpEmail('customer@example.com', '482913', 'ORD-000123');

    const payload = send.mock.calls[0][0];
    expect(payload.to).toBe('customer@example.com');
    expect(payload.subject).toBe('Delivery confirmation - ORD-000123');
    expect(payload.html).toContain('482913');
    expect(payload.html).toContain('ORD-000123');
  });

  it('surfaces a provider failure when sending the OTP', async () => {
    const { service, send } = buildService();
    send.mockResolvedValueOnce({ data: { id: '' }, error: { message: 'network' } } as never);

    await expect(
      service.sendDeliveryOtpEmail('customer@example.com', '482913', 'ORD-1'),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});
