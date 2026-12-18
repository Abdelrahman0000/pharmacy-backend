import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AppModule } from '../../../src/app.module.js';
import { EmailService } from '../../../src/email/email.service.js';
import { PasswordService } from '../../../src/password/Password.service.js';

export type SentEmail =
  | { kind: 'verification'; to: string; token: string }
  | { kind: 'password-reset'; to: string; token: string }
  | { kind: 'delivery-otp'; to: string; otp: string; orderNumber: string };

type DeliveryOtpEmail = Extract<SentEmail, { kind: 'delivery-otp' }>;
type VerificationEmail = Extract<SentEmail, { kind: 'verification' }>;
type ResetEmail = Extract<SentEmail, { kind: 'password-reset' }>;

export class RecordingEmailAdapter {
  readonly sent: SentEmail[] = [];

  failNextDeliveryOtp = false;

  async sendVerificationEmail(to: string, token: string): Promise<void> {
    this.sent.push({ kind: 'verification', to, token });
  }

  async sendDeliveryOtpEmail(
    to: string,
    otp: string,
    orderNumber: string,
  ): Promise<void> {
    if (this.failNextDeliveryOtp) {
      this.failNextDeliveryOtp = false;
      throw new Error('email provider unavailable');
    }

    this.sent.push({ kind: 'delivery-otp', to, otp, orderNumber });
  }

  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    this.sent.push({ kind: 'password-reset', to, token });
  }

  latestDeliveryOtp(orderNumber?: string): string | undefined {
    return this.deliveryOtps(orderNumber).at(-1)?.otp;
  }

  deliveryOtps(orderNumber?: string): DeliveryOtpEmail[] {
    return this.sent.filter(
      (email): email is DeliveryOtpEmail =>
        email.kind === 'delivery-otp' &&
        (orderNumber === undefined || email.orderNumber === orderNumber),
    );
  }

  verificationToken(to: string): string | undefined {
    return this.sent
      .filter(
        (email): email is VerificationEmail =>
          email.kind === 'verification' && email.to === to,
      )
      .at(-1)?.token;
  }

  resetToken(to: string): string | undefined {
    return this.sent
      .filter(
        (email): email is ResetEmail =>
          email.kind === 'password-reset' && email.to === to,
      )
      .at(-1)?.token;
  }

  reset(): void {
    this.sent.length = 0;
    this.failNextDeliveryOtp = false;
  }
}

export type TestApplication = {
  app: INestApplication;
  email: RecordingEmailAdapter;
  close: () => Promise<void>;
};

export async function createTestApplication(): Promise<TestApplication> {
  const email = new RecordingEmailAdapter();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EmailService)
    .useValue(email)
    .overrideProvider(PasswordService)
    .useValue(email)
    .compile();

  const app = moduleRef.createNestApplication();

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  await app.init();

  return {
    app,
    email,
    close: async () => {
      await app.close();
    },
  };
}
