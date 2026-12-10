import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { vi } from 'vitest';

import { AuthController } from '../src/auth/auth.controller.js';
import { AuthService } from '../src/auth/auth.service.js';
import { SuppliersController } from '../src/suppliers/suppliers.controller.js';
import { SuppliersService } from '../src/suppliers/suppliers.service.js';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy.js';
import { EmailService } from '../src/email/email.service.js';
import { PasswordService } from '../src/password/Password.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const JWT_SECRET = 'auth-flow-e2e-secret';

const emailService = { sendVerificationEmail: vi.fn() };
const passwordService = { sendPasswordResetEmail: vi.fn() };

describe.skipIf(!DATABASE_URL)('Auth flow (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let employeeRoleId: number;
  let counter = 0;

  const nextEmail = () => `user${++counter}@example.com`;
  const nextPhone = () => `010${String(++counter).padStart(8, '0')}`;

  const register = (body: Record<string, unknown>) =>
    request(app.getHttpServer()).post('/auth/register').send(body);

  const validRegistration = (overrides: Record<string, unknown> = {}) => ({
    name: 'Test User',
    email: nextEmail(),
    phone: nextPhone(),
    password: 'Password1',
    address: 'Cairo',
    ...overrides,
  });

  const login = (email: string, password: string) =>
    request(app.getHttpServer()).post('/auth/login').send({ email, password });

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({
          secret: JWT_SECRET,
          signOptions: { expiresIn: '1h' },
        }),
      ],
      controllers: [AuthController, SuppliersController],
      providers: [
        AuthService,
        SuppliersService,
        JwtAuthGuard,
        PermissionsGuard,
        JwtStrategy,
        PrismaService,
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: () => JWT_SECRET,
            get: (key: string) => (key === 'JWT_SECRET' ? JWT_SECRET : undefined),
          },
        },
        { provide: EmailService, useValue: emailService },
        { provide: PasswordService, useValue: passwordService },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = moduleFixture.get(PrismaService);

    await prisma.purchaseItem.deleteMany();
    await prisma.purchase.deleteMany();
    await prisma.salesReturnItem.deleteMany();
    await prisma.salesReturn.deleteMany();
    await prisma.salesItem.deleteMany();
    await prisma.sales.deleteMany();
    await prisma.stockRequest.deleteMany();
    await prisma.stockMovement.deleteMany();
    await prisma.inventory.deleteMany();
    await prisma.batch.deleteMany();
    await prisma.branchProduct.deleteMany();
    await prisma.product.deleteMany();
    await prisma.supplier.deleteMany();
    await prisma.emailVerificationToken.deleteMany();
    await prisma.passwordResetToken.deleteMany();
    await prisma.userBranch.deleteMany();
    await prisma.user.deleteMany();
    await prisma.rolePermission.deleteMany();
    await prisma.permission.deleteMany();
    await prisma.role.deleteMany();
    await prisma.branch.deleteMany();

    await prisma.role.create({ data: { name: 'CUSTOMER' } });

    const permission = await prisma.permission.create({
      data: { code: 'VIEW_SUPPLIERS', name: 'VIEW_SUPPLIERS' },
    });

    const employeeRole = await prisma.role.create({ data: { name: 'EMPLOYEE' } });
    employeeRoleId = employeeRole.id;

    await prisma.rolePermission.create({
      data: { roleId: employeeRole.id, permissionId: permission.id },
    });
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    emailService.sendVerificationEmail.mockReset();
    emailService.sendVerificationEmail.mockResolvedValue(undefined);
    passwordService.sendPasswordResetEmail.mockReset();
    passwordService.sendPasswordResetEmail.mockResolvedValue(undefined);
  });

  it('returns the result of the verify-email transaction', async () => {
    const data = validRegistration();

    await register(data).expect(201);

    const token = emailService.sendVerificationEmail.mock.calls[0][1];

    const response = await request(app.getHttpServer())
      .post('/auth/verify-email')
      .send({ token })
      .expect(201);

    expect(response.body).toEqual({ message: 'Email verified successfully' });
  });

  it('resends the verification email when an unverified account is registered again', async () => {
    const data = validRegistration();

    emailService.sendVerificationEmail.mockRejectedValueOnce(
      new Error('email provider unavailable'),
    );

    const failedResponse = await register(data).expect(201);

    expect(failedResponse.body.verificationEmailSent).toBe(false);

    const pendingUser = await prisma.user.findUnique({
      where: { email: data.email as string },
    });

    expect(pendingUser).not.toBeNull();
    expect(pendingUser?.isEmailVerified).toBe(false);

    const response = await register(data).expect(201);

    expect(response.body.email).toBe(data.email);
    expect(response.body.verificationEmailSent).toBe(true);
    expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(2);

    const tokens = await prisma.emailVerificationToken.findMany({
      where: { userId: pendingUser!.id },
    });

    expect(tokens).toHaveLength(1);
  });

  it('resends a verification email for an unverified account on request', async () => {
    const data = validRegistration();

    await register(data).expect(201);
    emailService.sendVerificationEmail.mockClear();

    const response = await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: data.email })
      .expect(201);

    expect(response.body).toEqual({
      message:
        'If the account exists and is not verified, a verification email will be sent',
    });
    expect(emailService.sendVerificationEmail).toHaveBeenCalledTimes(1);
  });

  it('does not send a verification email for an already verified account', async () => {
    const data = validRegistration();

    await register(data).expect(201);

    await prisma.user.update({
      where: { email: data.email as string },
      data: { isEmailVerified: true },
    });

    emailService.sendVerificationEmail.mockClear();

    await request(app.getHttpServer())
      .post('/auth/resend-verification')
      .send({ email: data.email })
      .expect(201);

    expect(emailService.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('revokes issued tokens after a password reset', async () => {
    const email = nextEmail();

    await prisma.user.create({
      data: {
        name: 'Employee',
        email,
        phone: nextPhone(),
        password: await argon2.hash('OldPassword1'),
        isEmailVerified: true,
        roleId: employeeRoleId,
      },
    });

    const loginResponse = await login(email, 'OldPassword1').expect(201);
    const oldToken = loginResponse.body.accessToken as string;

    await request(app.getHttpServer())
      .get('/suppliers')
      .set('Authorization', `Bearer ${oldToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email })
      .expect(201);

    const resetToken = passwordService.sendPasswordResetEmail.mock
      .calls[0][1] as string;

    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ token: resetToken, password: 'NewPassword1' })
      .expect(201);

    await request(app.getHttpServer())
      .get('/suppliers')
      .set('Authorization', `Bearer ${oldToken}`)
      .expect(401);

    const newLoginResponse = await login(email, 'NewPassword1').expect(201);

    await request(app.getHttpServer())
      .get('/suppliers')
      .set('Authorization', `Bearer ${newLoginResponse.body.accessToken}`)
      .expect(200);
  });

  it('rejects an invalid phone number', async () => {
    await register(validRegistration({ phone: '12345' })).expect(400);
    await register(validRegistration({ phone: '0101234abcd' })).expect(400);
  });

  it('accepts Egyptian and international phone numbers', async () => {
    const local = validRegistration({ phone: nextPhone() });
    const withCountryCode = validRegistration({ phone: `+2010${nextPhone().slice(3)}` });
    const international = validRegistration({ phone: '+14155552671' });

    await register(local).expect(201);
    await register(withCountryCode).expect(201);
    await register(international).expect(201);
  });

  it('rejects a password longer than 64 characters', async () => {
    const longPassword = 'a'.repeat(65);

    await register(validRegistration({ password: longPassword })).expect(400);

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: nextEmail(), password: longPassword })
      .expect(400);

    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ token: 'a'.repeat(64), password: longPassword })
      .expect(400);
  });
});
