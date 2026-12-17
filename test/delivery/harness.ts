/**
 * Delivery module e2e harness.
 *
 * Boots the real AppModule against TEST_DATABASE_URL (never the dev DB). The
 * only substitution is EmailService, replaced by the capture mock so the OTP
 * flow can be asserted without sending real mail through Resend.
 *
 * Seeding lives in `test/helpers/seed.ts`; the methods on this class are thin
 * wrappers so a spec can call `h.createUser(...)` after it has the harness.
 */
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';

import { AppModule } from '../../src/app.module.js';
import type { RoleName } from '../helpers/rbac.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { EmailService } from '../../src/email/email.service.js';
import { emailMock } from '../helpers/email.mock.js';
import {
  DELIVERY_AGENT,
  TEST_PASSWORD,
  createBranch,
  createProduct,
  createReadyOrder,
  createUser,
  createZone,
  grantPermission,
  resetDatabase,
  revokePermission,
  seedOrder,
  seedRbac,
  seedStock,
  tokenFor,
} from '../helpers/seed.js';

export { DELIVERY_AGENT, TEST_PASSWORD };
export type { RoleName } from '../helpers/rbac.js';

export type CapturedOtp = { email: string; otp: string; orderNumber: string };

/** Backwards-compatible view of the e-mail mock used by the specs. */
export const outbox = {
  get otps(): CapturedOtp[] {
    return emailMock.sent;
  },
  get verification() {
    return emailMock.verification;
  },
  get reset() {
    return emailMock.reset;
  },
  clear() {
    emailMock.clear();
  },
};

export const emailStub = emailMock;

export class Harness {
  app!: INestApplication;
  prisma!: PrismaService;
  jwt!: JwtService;
  private passwordHash!: string;

  async init() {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailService)
      .useValue(emailStub)
      .compile();

    this.app = moduleRef.createNestApplication();

    // Mirrors src/main.ts exactly so validation behaviour is the real one.
    this.app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await this.app.init();

    this.prisma = this.app.get(PrismaService);
    this.jwt = this.app.get(JwtService);
    this.passwordHash = await argon2.hash(TEST_PASSWORD);
    outbox.clear();
  }

  async close() {
    await this.app.close();
  }

  http() {
    return this.app.getHttpServer();
  }

  truncateAll() {
    return resetDatabase(this.prisma);
  }

  seedRbac() {
    return seedRbac(this.prisma);
  }

  grantPermission(role: RoleName, code: string) {
    return grantPermission(this.prisma, role, code);
  }

  revokePermission(role: RoleName, code: string) {
    return revokePermission(this.prisma, role, code);
  }

  createUser(
    opts: Parameters<typeof createUser>[2],
  ): ReturnType<typeof createUser> {
    return createUser(this.prisma, this.passwordHash, opts);
  }

  tokenFor(userId: number) {
    return tokenFor(this.jwt, userId);
  }

  createBranch(opts: Parameters<typeof createBranch>[1]) {
    return createBranch(this.prisma, opts);
  }

  createZone(opts: Parameters<typeof createZone>[1]) {
    return createZone(this.prisma, opts);
  }

  createProduct(opts: Parameters<typeof createProduct>[1]) {
    return createProduct(this.prisma, opts);
  }

  seedStock(opts: Parameters<typeof seedStock>[1]) {
    return seedStock(this.prisma, opts);
  }

  seedOrder(opts: Parameters<typeof seedOrder>[1]) {
    return seedOrder(this.prisma, opts);
  }

  createReadyOrder(opts: Parameters<typeof createReadyOrder>[1]) {
    return createReadyOrder(this.prisma, opts);
  }
}

export async function createHarness() {
  const harness = new Harness();
  await harness.init();
  return harness;
}
