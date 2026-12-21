import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { createClient, resetDatabase } from './support/database.js';
import { DEFAULT_PASSWORD, createTestUser, login } from './support/auth.js';
import { AUTH_RATE_LIMITS } from '../../src/auth/rate-limit/rate-limit.rules.js';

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

async function attemptLogins(email: string, times: number) {
  const responses = [];

  for (let index = 0; index < times; index += 1) {
    responses.push(
      await http().post('/auth/login').send({ email, password: 'WrongPassword1!' }),
    );
  }

  return responses;
}

describe('E2E auth rate limiting: login', () => {
  it('allows attempts up to the account limit and rejects the next one', async () => {
    const user = await createTestUser(prisma, 'CUSTOMER');
    const limit = AUTH_RATE_LIMITS.loginByAccount.limit;

    const responses = await attemptLogins(user.email, limit);

    expect(responses.every((response) => response.status === 400)).toBe(true);

    const blocked = await http()
      .post('/auth/login')
      .send({ email: user.email, password: 'WrongPassword1!' });

    expect(blocked.status).toBe(429);
    expect(blocked.body.statusCode).toBe(429);
    expect(blocked.body.message).toBe('Too many attempts. Try again later.');
    expect(blocked.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('does not block a different account once one account is limited', async () => {
    const blockedUser = await createTestUser(prisma, 'CUSTOMER');
    const otherUser = await createTestUser(prisma, 'CUSTOMER');

    await attemptLogins(blockedUser.email, AUTH_RATE_LIMITS.loginByAccount.limit + 1);

    const other = await http()
      .post('/auth/login')
      .send({ email: otherUser.email, password: DEFAULT_PASSWORD });

    expect(other.status).toBe(201);
  });

  it('returns the same rejection for an address that does not exist', async () => {
    const known = await createTestUser(prisma, 'CUSTOMER');
    const unknown = 'no-such-account@example.com';

    await attemptLogins(known.email, AUTH_RATE_LIMITS.loginByAccount.limit + 1);
    const knownBlocked = await http()
      .post('/auth/login')
      .send({ email: known.email, password: 'WrongPassword1!' });

    await resetDatabase(prisma);
    await attemptLogins(unknown, AUTH_RATE_LIMITS.loginByAccount.limit + 1);
    const unknownBlocked = await http()
      .post('/auth/login')
      .send({ email: unknown, password: 'WrongPassword1!' });

    expect(knownBlocked.status).toBe(429);
    expect(unknownBlocked.status).toBe(429);
    expect(unknownBlocked.body).toEqual(knownBlocked.body);
  });

  it('stays consistent under concurrent attempts', async () => {
    const user = await createTestUser(prisma, 'CUSTOMER');
    const limit = AUTH_RATE_LIMITS.loginByAccount.limit;

    const responses = await Promise.all(
      Array.from({ length: limit + 4 }, () =>
        http().post('/auth/login').send({ email: user.email, password: 'WrongPassword1!' }),
      ),
    );

    const statuses = responses.map((response) => response.status);

    expect(statuses.some((status) => status === 429)).toBe(true);
    expect(statuses.every((status) => status === 400 || status === 429)).toBe(true);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(4);
  });

  it('counts the address case-insensitively', async () => {
    const user = await createTestUser(prisma, 'CUSTOMER');
    const limit = AUTH_RATE_LIMITS.loginByAccount.limit;

    for (let index = 0; index < limit; index += 1) {
      await http()
        .post('/auth/login')
        .send({ email: user.email.toUpperCase(), password: 'WrongPassword1!' });
    }

    const blocked = await http()
      .post('/auth/login')
      .send({ email: user.email, password: 'WrongPassword1!' });

    expect(blocked.status).toBe(429);
  });
});

describe('E2E auth rate limiting: other authentication endpoints', () => {
  it('limits password reset requests per account', async () => {
    const user = await createTestUser(prisma, 'CUSTOMER');
    const limit = AUTH_RATE_LIMITS.forgotPasswordByAccount.limit;

    for (let index = 0; index < limit; index += 1) {
      const allowed = await http()
        .post('/auth/forgot-password')
        .send({ email: user.email });

      expect(allowed.status).toBe(201);
    }

    const blocked = await http()
      .post('/auth/forgot-password')
      .send({ email: user.email });

    expect(blocked.status).toBe(429);
    expect(ctx.email.sent.filter((email) => email.kind === 'password-reset')).toHaveLength(
      limit,
    );
  });

  it('limits reset attempts per token', async () => {
    const limit = AUTH_RATE_LIMITS.resetPasswordByToken.limit;

    for (let index = 0; index < limit; index += 1) {
      const response = await http()
        .post('/auth/reset-password')
        .send({ token: 'a'.repeat(64), password: 'Password123!' });

      expect(response.status).toBe(400);
    }

    const blocked = await http()
      .post('/auth/reset-password')
      .send({ token: 'a'.repeat(64), password: 'Password123!' });

    expect(blocked.status).toBe(429);
  });

  it('limits registrations per client address', async () => {
    const limit = AUTH_RATE_LIMITS.registerByIp.limit;

    for (let index = 0; index < limit; index += 1) {
      const response = await http().post('/auth/register').send({
        name: `Customer ${index}`,
        email: `rate-limit-${index}@example.com`,
        phone: `+2010000${String(index).padStart(5, '0')}`,
        password: 'Password123!',
      });

      expect(response.status).toBe(201);
    }

    const blocked = await http().post('/auth/register').send({
      name: 'Customer blocked',
      email: 'rate-limit-blocked@example.com',
      phone: '+201099999999',
      password: 'Password123!',
    });

    expect(blocked.status).toBe(429);
  }, 60_000);

  it('limits email verification attempts per client address', async () => {
    const limit = AUTH_RATE_LIMITS.verifyEmailByIp.limit;

    for (let index = 0; index < limit; index += 1) {
      const response = await http()
        .post('/auth/verify-email')
        .send({ token: `${index}`.padStart(64, '0') });

      expect(response.status).toBe(400);
    }

    const blocked = await http()
      .post('/auth/verify-email')
      .send({ token: 'f'.repeat(64) });

    expect(blocked.status).toBe(429);
  });
});
