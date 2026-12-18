import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { createClient, resetDatabase } from './support/database.js';
import { bearer, login, signTokenFor } from './support/auth.js';
import { seedBranch, seedCustomer, seedStaff } from './support/fixtures.js';

const prisma = createClient();

let ctx: TestApplication;

beforeAll(async () => {
  ctx = await createTestApplication();
});

afterAll(async () => {
  await ctx.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  ctx.email.reset();
});

function http() {
  return request(ctx.app.getHttpServer());
}

describe('E2E auth: registration', () => {
  it('registers a customer and sends a verification email', async () => {
    const response = await http().post('/auth/register').send({
      name: 'New Customer',
      email: 'new-customer@example.com',
      phone: '+201111111111',
      password: 'Password123!',
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      email: 'new-customer@example.com',
      name: 'New Customer',
    });
    expect(response.body).not.toHaveProperty('password');

    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'new-customer@example.com' },
      select: { id: true, isEmailVerified: true, role: { select: { name: true } } },
    });

    expect(stored.role.name).toBe('CUSTOMER');
    expect(stored.isEmailVerified).toBe(false);
    expect(stored.id).toBe(response.body.id);

    expect(ctx.email.verificationToken('new-customer@example.com')).toMatch(
      /^[a-f0-9]{64}$/,
    );
  });

  it('rejects a duplicate email with 409 and keeps a single user row', async () => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } });
    await prisma.user.create({
      data: {
        name: 'Existing',
        email: 'duplicate@example.com',
        phone: '+201222222222',
        password: 'hash',
        roleId: role.id,
      },
    });

    const response = await http().post('/auth/register').send({
      name: 'Duplicate',
      email: 'duplicate@example.com',
      phone: '+201333333333',
      password: 'Password123!',
    });

    expect(response.status).toBe(409);
    expect(await prisma.user.count({ where: { email: 'duplicate@example.com' } })).toBe(1);
  });

  it('rejects unknown fields instead of silently dropping them', async () => {
    const response = await http().post('/auth/register').send({
      name: 'Privilege Escalation',
      email: 'escalate@example.com',
      phone: '+201444444444',
      password: 'Password123!',
      roleId: 1,
    });

    expect(response.status).toBe(400);
    expect(await prisma.user.count({ where: { email: 'escalate@example.com' } })).toBe(0);
  });

  it('rejects a password shorter than the minimum length', async () => {
    const response = await http().post('/auth/register').send({
      name: 'Short Password',
      email: 'short@example.com',
      phone: '+201555555555',
      password: 'short',
    });

    expect(response.status).toBe(400);
    expect(await prisma.user.count({ where: { email: 'short@example.com' } })).toBe(0);
  });
});

describe('E2E auth: email verification', () => {
  it('verifies an email token and allows login afterwards', async () => {
    await http()
      .post('/auth/register')
      .send({
        name: 'Verify Me',
        email: 'verify-me@example.com',
        phone: '+201666666666',
        password: 'Password123!',
      })
      .expect(201);

    const token = ctx.email.verificationToken('verify-me@example.com');
    expect(token).toBeDefined();

    await http().post('/auth/verify-email').send({ token }).expect(201);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: 'verify-me@example.com' },
      select: { isEmailVerified: true },
    });
    expect(stored.isEmailVerified).toBe(true);

    const loginResponse = await login(ctx.app, 'verify-me@example.com', 'Password123!');
    expect(loginResponse.status).toBe(201);
    expect(loginResponse.body.accessToken).toEqual(expect.any(String));
    expect(loginResponse.body.user).not.toHaveProperty('password');
  });

  it('rejects a malformed verification token', async () => {
    const response = await http()
      .post('/auth/verify-email')
      .send({ token: 'not-a-real-token' });

    expect(response.status).toBe(400);
  });

  it('rejects an unknown but well-formed verification token', async () => {
    const response = await http()
      .post('/auth/verify-email')
      .send({ token: 'a'.repeat(64) });

    expect(response.status).toBe(400);
    expect(await prisma.emailVerificationToken.count()).toBe(0);
  });
});

describe('E2E auth: login', () => {
  it('issues a usable access token for valid credentials', async () => {
    const customer = await seedCustomer(prisma);

    const response = await login(ctx.app, customer.email, customer.password);

    expect(response.status).toBe(201);
    expect(response.body.accessToken).toEqual(expect.any(String));
    expect(response.body.user.id).toBe(customer.id);

    await http()
      .get('/cart')
      .set(bearer(response.body.accessToken))
      .expect(200);
  });

  it('rejects a wrong password without revealing which field was wrong', async () => {
    const customer = await seedCustomer(prisma);

    const response = await login(ctx.app, customer.email, 'WrongPassword123!');

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid email or password');
    expect(response.body).not.toHaveProperty('accessToken');
  });

  it('rejects an unknown email with the same message', async () => {
    const response = await login(ctx.app, 'nobody@example.com', 'Password123!');

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid email or password');
  });

  it('rejects an unverified account', async () => {
    const customer = await seedCustomer(prisma);
    await prisma.user.update({
      where: { id: customer.id },
      data: { isEmailVerified: false },
    });

    const response = await login(ctx.app, customer.email, customer.password);

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Email is not verified');
  });

  it('rejects a deactivated account', async () => {
    const customer = await seedCustomer(prisma);
    await prisma.user.update({
      where: { id: customer.id },
      data: { isActive: false },
    });

    const response = await login(ctx.app, customer.email, customer.password);

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Account is deactivated');
  });
});

describe('E2E auth: token validation', () => {
  it('rejects a protected route without a token', async () => {
    const response = await http().get('/orders');

    expect(response.status).toBe(401);
  });

  it('rejects a malformed authorization header', async () => {
    const response = await http().get('/orders').set('Authorization', 'Bearer not-a-jwt');

    expect(response.status).toBe(401);
  });

  it('rejects a token signed with a different secret', async () => {
    const customer = await seedCustomer(prisma);
    const forged = new JwtService({ secret: 'attacker-secret' }).sign({
      sub: customer.id,
    });

    const response = await http().get('/cart').set(bearer(forged));

    expect(response.status).toBe(401);
  });

  it('rejects a token whose signature was tampered with', async () => {
    const customer = await seedCustomer(prisma);
    const tampered = `${signTokenFor(customer.id).slice(0, -3)}abc`;

    const response = await http().get('/cart').set(bearer(tampered));

    expect(response.status).toBe(401);
  });

  it('rejects an expired token', async () => {
    const customer = await seedCustomer(prisma);
    const expired = signTokenFor(customer.id, '-1s');

    const response = await http().get('/cart').set(bearer(expired));

    expect(response.status).toBe(401);
  });

  it('rejects a token whose user was deleted', async () => {
    const customer = await seedCustomer(prisma);
    await prisma.user.delete({ where: { id: customer.id } });

    const response = await http().get('/cart').set(bearer(customer.token));

    expect(response.status).toBe(401);
  });

  it('rejects a token whose user was deactivated after issuance', async () => {
    const customer = await seedCustomer(prisma);
    await prisma.user.update({
      where: { id: customer.id },
      data: { isActive: false },
    });

    const response = await http().get('/cart').set(bearer(customer.token));

    expect(response.status).toBe(401);
  });

  it('rejects a token whose role was deactivated', async () => {
    const customer = await seedCustomer(prisma);
    await prisma.role.update({
      where: { id: customer.roleId },
      data: { isActive: false },
    });

    const response = await http().get('/cart').set(bearer(customer.token));

    expect(response.status).toBe(401);
  });

  it('accepts a valid token for a branch staff member', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', { branchId: branch.branchId });

    await http().get('/cart').set(bearer(staff.token)).expect(200);
  });
});

describe('E2E auth: password reset', () => {
  it('returns the same generic message for known and unknown emails', async () => {
    const customer = await seedCustomer(prisma);

    const known = await http()
      .post('/auth/forgot-password')
      .send({ email: customer.email });

    const unknown = await http()
      .post('/auth/forgot-password')
      .send({ email: 'ghost@example.com' });

    expect(known.status).toBe(201);
    expect(unknown.status).toBe(201);
    expect(known.body.message).toBe(unknown.body.message);
    expect(ctx.email.resetToken(customer.email)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('resets the password and invalidates the previous one', async () => {
    const customer = await seedCustomer(prisma);

    await http()
      .post('/auth/forgot-password')
      .send({ email: customer.email })
      .expect(201);

    const token = ctx.email.resetToken(customer.email);
    expect(token).toBeDefined();

    await http()
      .post('/auth/reset-password')
      .send({ token, password: 'BrandNewPass123!' })
      .expect(201);

    expect((await login(ctx.app, customer.email, customer.password)).status).toBe(400);
    expect((await login(ctx.app, customer.email, 'BrandNewPass123!')).status).toBe(201);

    const reuse = await http()
      .post('/auth/reset-password')
      .send({ token, password: 'AnotherPass123!' });

    expect(reuse.status).toBe(400);
  });
});
