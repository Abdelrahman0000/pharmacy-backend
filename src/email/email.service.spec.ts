import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EmailService } from './email.service.js';

type BrevoPayload = {
  sender: { email: string; name?: string };
  to: { email: string }[];
  subject: string;
  htmlContent: string;
};

const BASE_CONFIG = {
  BREVO_API_KEY: 'xkeysib-test-key',
  MAIL_FROM: 'Pharmora <no-reply@pharmacy.example.com>',
  FRONTEND_URL: 'https://pharmacy.example.com',
};

function buildService(overrides: Record<string, string | undefined> = {}) {
  const config = new ConfigService({ ...BASE_CONFIG, ...overrides });
  const service = new EmailService(config);
  const fetchMock = vi.fn(
    async () =>
      ({ ok: true, status: 201, text: async () => '' }) as unknown as Response,
  );

  vi.stubGlobal('fetch', fetchMock);

  return { service, fetchMock };
}

function sentPayload(fetchMock: ReturnType<typeof vi.fn>): BrevoPayload {
  const init = fetchMock.mock.calls[0][1] as { body: string };

  return JSON.parse(init.body) as BrevoPayload;
}

describe('EmailService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('refuses to construct without an API key', () => {
    expect(
      () => new EmailService(new ConfigService({ MAIL_FROM: 'a@b.com' })),
    ).toThrow('BREVO_API_KEY is not configured');
  });

  it('refuses to construct without a sender', () => {
    expect(
      () => new EmailService(new ConfigService({ BREVO_API_KEY: 'key' })),
    ).toThrow('MAIL_FROM is not configured');
  });

  it('sends the verification link with the encoded token', async () => {
    const { service, fetchMock } = buildService();

    await service.sendVerificationEmail('customer@example.com', 'abc+/=123');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.brevo.com/v3/smtp/email',
    );

    const payload = sentPayload(fetchMock);
    expect(payload.to).toEqual([{ email: 'customer@example.com' }]);
    expect(payload.sender).toEqual({
      email: 'no-reply@pharmacy.example.com',
      name: 'Pharmora',
    });
    expect(payload.subject).toBe('تأكيد بريدك الإلكتروني — Pharmora');
    expect(payload.htmlContent).toContain(
      'https://pharmacy.example.com/verify-email?token=abc%2B%2F%3D123',
    );
    expect(payload.htmlContent).toContain('30 دقيقة');
  });

  it('sends the reset link with the encoded token', async () => {
    const { service, fetchMock } = buildService();

    await service.sendPasswordResetEmail(
      'customer@example.com',
      'reset+/token',
    );

    const payload = sentPayload(fetchMock);
    expect(payload.to).toEqual([{ email: 'customer@example.com' }]);
    expect(payload.subject).toBe('إعادة تعيين كلمة المرور — Pharmora');
    expect(payload.htmlContent).toContain(
      'https://pharmacy.example.com/reset-password?token=reset%2B%2Ftoken',
    );
    expect(payload.htmlContent).toContain('30 دقيقة');
  });

  it('requires a frontend url to build the verification link', async () => {
    const { service } = buildService({ FRONTEND_URL: '' });

    await expect(
      service.sendVerificationEmail('customer@example.com', 'token'),
    ).rejects.toThrow('FRONTEND_URL is not configured');
  });

  it('surfaces a provider failure as a server error', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      text: async () => '{"message":"quota exceeded"}',
    } as unknown as Response);

    await expect(
      service.sendVerificationEmail('customer@example.com', 'token'),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('sends the delivery OTP with the order number', async () => {
    const { service, fetchMock } = buildService();

    await service.sendDeliveryOtpEmail(
      'customer@example.com',
      '482913',
      'ORD-000123',
    );

    const payload = sentPayload(fetchMock);
    expect(payload.subject).toContain('ORD-000123');
    expect(payload.htmlContent).toContain('482913');
  });

  it('surfaces a provider failure when sending the OTP', async () => {
    const { service, fetchMock } = buildService();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      text: async () => '',
    } as unknown as Response);

    await expect(
      service.sendDeliveryOtpEmail(
        'customer@example.com',
        '482913',
        'ORD-000123',
      ),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });
});
