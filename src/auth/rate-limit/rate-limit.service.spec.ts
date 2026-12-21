import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../prisma/prisma.service.js';
import { AUTH_RATE_LIMITS } from './rate-limit.rules.js';
import { RateLimitService, clientIp } from './rate-limit.service.js';

type CounterRow = { count: number; expiresAt: Date };

function buildService(result: CounterRow[] | Error) {
  const queryRaw = vi.fn(async () => {
    if (result instanceof Error) {
      throw result;
    }

    return result;
  });
  const executeRaw = vi.fn(async () => 0);
  const prisma = {
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
  } as unknown as PrismaService;

  return { service: new RateLimitService(prisma), queryRaw };
}

function futureDate(seconds = 600): Date {
  return new Date(Date.now() + seconds * 1000);
}

describe('RateLimitService', () => {
  it('allows a request that is within the limit', async () => {
    const { service } = buildService([
      { count: AUTH_RATE_LIMITS.loginByAccount.limit, expiresAt: futureDate() },
    ]);

    const decision = await service.consume(
      AUTH_RATE_LIMITS.loginByAccount,
      'customer@example.com',
    );

    expect(decision.allowed).toBe(true);
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('blocks the request that exceeds the limit', async () => {
    const { service } = buildService([
      {
        count: AUTH_RATE_LIMITS.loginByAccount.limit + 1,
        expiresAt: futureDate(120),
      },
    ]);

    const decision = await service.consume(
      AUTH_RATE_LIMITS.loginByAccount,
      'customer@example.com',
    );

    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
    expect(decision.retryAfterSeconds).toBeLessThanOrEqual(120);
  });

  it('namespaces the counter per rule and never stores the raw identifier', async () => {
    const { service, queryRaw } = buildService([
      { count: 1, expiresAt: futureDate() },
    ]);

    await service.consume(AUTH_RATE_LIMITS.loginByAccount, '  Customer@Example.com ');

    const values = queryRaw.mock.calls[0] as unknown as unknown[];
    const key = values[1] as string;

    expect(key.startsWith(`${AUTH_RATE_LIMITS.loginByAccount.bucket}:`)).toBe(
      true,
    );
    expect(key.toLowerCase()).not.toContain('customer@example.com');
  });

  it('counts identifiers that differ only by case or spacing in the same bucket', async () => {
    const { service, queryRaw } = buildService([
      { count: 1, expiresAt: futureDate() },
    ]);

    await service.consume(AUTH_RATE_LIMITS.loginByAccount, 'Customer@Example.com');
    await service.consume(AUTH_RATE_LIMITS.loginByAccount, ' customer@example.COM ');

    const first = (queryRaw.mock.calls[0] as unknown as unknown[])[1];
    const second = (queryRaw.mock.calls[1] as unknown as unknown[])[1];

    expect(first).toBe(second);
  });

  it('starts a new window when the stored counter has expired', async () => {
    const { service, queryRaw } = buildService([
      { count: 1, expiresAt: futureDate(900) },
    ]);

    const decision = await service.consume(
      AUTH_RATE_LIMITS.loginByAccount,
      'customer@example.com',
    );

    const values = queryRaw.mock.calls[0] as unknown as unknown[];
    const windowEnd = values[2] as Date;
    const now = values[3] as Date;

    expect(decision.allowed).toBe(true);
    expect(windowEnd.getTime() - now.getTime()).toBe(
      AUTH_RATE_LIMITS.loginByAccount.windowSeconds * 1000,
    );
  });

  it('allows the request when the counter store is unavailable', async () => {
    const { service } = buildService(new Error('relation does not exist'));

    const decision = await service.consume(
      AUTH_RATE_LIMITS.loginByAccount,
      'customer@example.com',
    );

    expect(decision).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('throws a 429 with a retry hint when a limit is exceeded', async () => {
    const { service } = buildService([
      { count: AUTH_RATE_LIMITS.registerByIp.limit + 1, expiresAt: futureDate(300) },
    ]);
    const setHeader = vi.fn();
    const response = { setHeader } as unknown as Parameters<
      RateLimitService['enforce']
    >[2];

    await expect(
      service.enforce(AUTH_RATE_LIMITS.registerByIp, ['203.0.113.10'], response),
    ).rejects.toBeInstanceOf(HttpException);

    try {
      await service.enforce(AUTH_RATE_LIMITS.registerByIp, ['203.0.113.10'], response);
    } catch (error) {
      const exception = error as HttpException;
      const body = exception.getResponse() as {
        statusCode: number;
        retryAfterSeconds: number;
      };

      expect(exception.getStatus()).toBe(429);
      expect(body.statusCode).toBe(429);
      expect(body.retryAfterSeconds).toBeGreaterThan(0);
    }

    expect(setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
  });

  it('stops at the first blocked identifier', async () => {
    const { service, queryRaw } = buildService([
      { count: AUTH_RATE_LIMITS.loginByIp.limit + 1, expiresAt: futureDate(60) },
    ]);

    await expect(
      service.enforce(AUTH_RATE_LIMITS.loginByIp, ['203.0.113.10', 'customer@example.com']),
    ).rejects.toBeInstanceOf(HttpException);

    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe('clientIp', () => {
  it('uses the request ip', () => {
    const request = {
      ip: '198.51.100.7',
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as Parameters<typeof clientIp>[0];

    expect(clientIp(request)).toBe('198.51.100.7');
  });

  it('falls back to the socket address', () => {
    const request = {
      ip: undefined,
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as Parameters<typeof clientIp>[0];

    expect(clientIp(request)).toBe('10.0.0.1');
  });
});
