import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import * as argon2 from 'argon2';
import { JwtService } from '@nestjs/jwt';
import { BadRequestException, ConflictException } from '@nestjs/common';

import { AuthService } from '../../src/auth/auth.service.js';
import type { EmailService } from '../../src/email/email.service.js';
import type { PasswordService } from '../../src/password/Password.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import { assignBranch, createBranch, createRole, createUser, daysFromNow, uniqueSuffix } from './support/factories.js';
import { grantPermissions } from './support/database.js';

const prisma = createClient();

const emailStub = {
  sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
  sendDeliveryOtpEmail: vi.fn().mockResolvedValue(undefined),
} as unknown as EmailService;

const passwordStub = {
  sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
} as unknown as PasswordService;

const jwt = new JwtService({
  secret: process.env.JWT_SECRET,
  signOptions: { expiresIn: '1h' },
});

const service = new AuthService(
  jwt,
  prisma as unknown as PrismaService,
  emailStub,
  passwordStub,
);

let customerRoleId: number;

beforeEach(async () => {
  await truncateAll(prisma);
  const role = await createRole(prisma, 'CUSTOMER');
  customerRoleId = role.id;
  vi.clearAllMocks();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('AuthService.register', () => {
  it('creates a verified-pending customer with a hashed password and returns the profile', async () => {
    const email = `new-${uniqueSuffix()}@example.com`;

    const result = await service.register({
      name: 'New Customer',
      email,
      phone: '+201111111111',
      password: 'SuperSecret1',
    });

    const stored = await prisma.user.findUnique({ where: { email } });

    expect(stored).not.toBeNull();
    expect(stored?.isEmailVerified).toBe(false);
    expect(stored?.roleId).toBe(customerRoleId);
    expect(stored?.password).not.toBe('SuperSecret1');
    expect(await argon2.verify(stored!.password, 'SuperSecret1')).toBe(true);
    expect(result).not.toHaveProperty('password');
    expect(result.email).toBe(email);
    expect(emailStub.sendVerificationEmail).toHaveBeenCalledTimes(1);
  });

  it('stores only the sha256 hash of the verification token', async () => {
    const email = `token-${uniqueSuffix()}@example.com`;

    await service.register({
      name: 'Token Customer',
      email,
      phone: '+201111111112',
      password: 'SuperSecret1',
    });

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const tokens = await prisma.emailVerificationToken.findMany({
      where: { userId: user.id },
    });

    expect(tokens).toHaveLength(1);
    expect(tokens[0].token).toMatch(/^[a-f0-9]{64}$/);
    expect(tokens[0].expiresAt.getTime()).toBeGreaterThan(Date.now());
    const plaintext = (emailStub.sendVerificationEmail as unknown as {
      mock: { calls: unknown[][] };
    }).mock.calls[0][1] as string;
    expect(tokens[0].token).toBe(createHash('sha256').update(plaintext).digest('hex'));
    expect(tokens[0].token).not.toBe(plaintext);
  });

  it('rejects a duplicate email with ConflictException', async () => {
    const email = `dupe-${uniqueSuffix()}@example.com`;
    await createUser(prisma, customerRoleId, { email });

    await expect(
      service.register({
        name: 'Dupe',
        email,
        phone: '+201111111113',
        password: 'SuperSecret1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a duplicate phone number with ConflictException', async () => {
    const phone = '+201111111114';
    await createUser(prisma, customerRoleId, { phone });

    await expect(
      service.register({
        name: 'Dupe',
        email: `dupe2-${uniqueSuffix()}@example.com`,
        phone,
        password: 'SuperSecret1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('AuthService.verifyEmail', () => {
  it('marks the user verified and consumes the token', async () => {
    const user = await createUser(prisma, customerRoleId, { isEmailVerified: false });
    const token = createHash('sha256').update('plain-token-value').digest('hex');

    await prisma.emailVerificationToken.create({
      data: { userId: user.id, token, expiresAt: daysFromNow(1) },
    });

    await service.verifyEmail({ token: 'plain-token-value' } as never);

    const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(updated.isEmailVerified).toBe(true);
    expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
  });

  it('rejects an unknown token', async () => {
    await expect(
      service.verifyEmail({ token: 'deadbeef'.repeat(8) } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an expired token and leaves the user unverified', async () => {
    const user = await createUser(prisma, customerRoleId, { isEmailVerified: false });
    const token = createHash('sha256').update('expired-token').digest('hex');

    await prisma.emailVerificationToken.create({
      data: { userId: user.id, token, expiresAt: daysFromNow(-1) },
    });

    await expect(
      service.verifyEmail({ token: 'expired-token' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);

    const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(unchanged.isEmailVerified).toBe(false);
    expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(1);
  });
});

describe('AuthService.login', () => {
  async function activeUser(password = 'SuperSecret1', overrides: Record<string, unknown> = {}) {
    const hash = await argon2.hash(password);
    return createUser(prisma, customerRoleId, { password: hash, ...overrides });
  }

  it('returns an access token and never leaks the password hash', async () => {
    const user = await activeUser();

    const result = await service.login({ email: user.email, password: 'SuperSecret1' });

    expect(result.user.id).toBe(user.id);
    expect(result.user).not.toHaveProperty('password');
    const payload = await jwt.verifyAsync(result.accessToken);
    expect(payload.sub).toBe(user.id);
    expect(typeof payload.exp).toBe('number');
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('rejects a wrong password', async () => {
    const user = await activeUser();

    await expect(
      service.login({ email: user.email, password: 'WrongPassword1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unknown email with the same error as a wrong password', async () => {
    await expect(
      service.login({ email: 'nobody@example.com', password: 'SuperSecret1' }),
    ).rejects.toThrow('Invalid email or password');
  });

  it('rejects an unverified email', async () => {
    const user = await activeUser('SuperSecret1', { isEmailVerified: false });

    await expect(
      service.login({ email: user.email, password: 'SuperSecret1' }),
    ).rejects.toThrow('Email is not verified');
  });

  it('rejects a deactivated account', async () => {
    const user = await activeUser('SuperSecret1', { isActive: false });

    await expect(
      service.login({ email: user.email, password: 'SuperSecret1' }),
    ).rejects.toThrow('Account is deactivated');
  });

  it('rejects a missing password before querying the database', async () => {
    await expect(service.login({ email: 'x@example.com', password: '' })).rejects.toThrow(
      'Email and password are required',
    );
  });
});

describe('AuthService.forgotPassword', () => {
  it('returns the same message for unknown emails to avoid enumeration', async () => {
    const result = await service.forgotPassword({ email: 'ghost@example.com' });

    expect(result).toEqual({ message: 'If the email exists, a reset link will be sent' });
    expect(passwordStub.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('replaces any previous reset token for the same user', async () => {
    const user = await createUser(prisma, customerRoleId);

    await service.forgotPassword({ email: user.email });
    await service.forgotPassword({ email: user.email });

    const tokens = await prisma.passwordResetToken.findMany({ where: { userId: user.id } });
    expect(tokens).toHaveLength(1);
    expect(passwordStub.sendPasswordResetEmail).toHaveBeenCalledTimes(2);
  });
});

describe('AuthService.resetPassword', () => {
  it('updates the password hash and consumes the token', async () => {
    const user = await createUser(prisma, customerRoleId);
    const plaintext = 'reset-token-value';
    const token = createHash('sha256').update(plaintext).digest('hex');

    await prisma.passwordResetToken.create({
      data: { userId: user.id, token, expiresAt: daysFromNow(1) },
    });

    const result = await service.resetPassword({ token: plaintext, password: 'BrandNewPass1' });

    expect(result.message).toBe('Password reset successfully');
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await argon2.verify(updated.password, 'BrandNewPass1')).toBe(true);
    expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(0);

    await expect(
      service.resetPassword({ token: plaintext, password: 'AnotherPass1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an expired token without changing the password', async () => {
    const user = await createUser(prisma, customerRoleId);
    const before = user.password;
    const plaintext = 'expired-reset-token';
    const token = createHash('sha256').update(plaintext).digest('hex');

    await prisma.passwordResetToken.create({
      data: { userId: user.id, token, expiresAt: daysFromNow(-1) },
    });

    await expect(
      service.resetPassword({ token: plaintext, password: 'BrandNewPass1' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.password).toBe(before);
  });
});

describe('AuthService.getSession', () => {
  it('returns the active employee profile, role permissions, branch assignments and primary job title', async () => {
    const role = await createRole(prisma, 'BRANCH_MANAGER');
    await grantPermissions(prisma, role.id, ['VIEW_ORDERS', 'MANAGE_ORDERS']);
    const user = await createUser(prisma, role.id);
    const branch = await createBranch(prisma);
    await assignBranch(prisma, user.id, branch.id, { isOnDuty: true });
    const jobTitle = await prisma.jobTitle.create({
      data: { name: 'PHARMACIST', isActive: true },
    });
    await prisma.userJobTitle.create({
      data: {
        userId: user.id,
        jobTitleId: jobTitle.id,
        isPrimary: true,
      },
    });

    const session = await service.getSession(user.id);

    expect(session).toEqual({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
      role: { name: 'BRANCH_MANAGER' },
      permissions: ['VIEW_ORDERS', 'MANAGE_ORDERS'],
      branchScope: 'ASSIGNED',
      branches: [{ id: branch.id, name: branch.name, isOnDuty: true }],
      jobTitle: { id: jobTitle.id, name: 'PHARMACIST' },
    });
  });

  it('returns all-branch scope and an empty branch list for the company owner', async () => {
    const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
    await grantPermissions(prisma, ownerRole.id, ['VIEW_ORDERS']);
    const owner = await createUser(prisma, ownerRole.id);
    const branch = await createBranch(prisma);
    await assignBranch(prisma, owner.id, branch.id);

    const session = await service.getSession(owner.id);

    expect(session.branchScope).toBe('ALL');
    expect(session.branches).toEqual([]);
  });

  it('returns an empty permissions list for a customer', async () => {
    const customer = await createUser(prisma, customerRoleId);

    const session = await service.getSession(customer.id);

    expect(session.role).toEqual({ name: 'CUSTOMER' });
    expect(session.permissions).toEqual([]);
    expect(session.branchScope).toBe('ASSIGNED');
    expect(session.branches).toEqual([]);
  });
});
