import { describe, expect, it, vi } from 'vitest';

import { PasswordService } from './Password.service.js';
import type { EmailService } from '../email/email.service.js';

function buildService() {
  const sendPasswordResetEmail = vi.fn(async () => undefined);
  const emailService = { sendPasswordResetEmail } as unknown as EmailService;
  const service = new PasswordService(emailService);

  return { service, sendPasswordResetEmail };
}

describe('PasswordService', () => {
  it('delegates the reset email to the email service', async () => {
    const { service, sendPasswordResetEmail } = buildService();

    await service.sendPasswordResetEmail('customer@example.com', 'reset-token');

    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordResetEmail).toHaveBeenCalledWith(
      'customer@example.com',
      'reset-token',
    );
  });

  it('propagates email failures', async () => {
    const { service, sendPasswordResetEmail } = buildService();
    sendPasswordResetEmail.mockRejectedValueOnce(new Error('provider down'));

    await expect(
      service.sendPasswordResetEmail('customer@example.com', 'reset-token'),
    ).rejects.toThrow('provider down');
  });
});
