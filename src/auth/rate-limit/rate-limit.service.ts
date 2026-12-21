import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';

import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthRateLimitRule } from './rate-limit.rules.js';

type CounterRow = { count: number; expiresAt: Date };

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

const PRUNE_PROBABILITY = 0.02;

export function clientIp(request: Request): string {
  return request.ip ?? request.socket?.remoteAddress ?? 'unknown';
}

@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);

  constructor(private readonly prisma: PrismaService) {}

  private bucketKey(rule: AuthRateLimitRule, identifier: string): string {
    const digest = createHash('sha256')
      .update(identifier.trim().toLowerCase())
      .digest('hex');

    return `${rule.bucket}:${digest}`;
  }

  async consume(
    rule: AuthRateLimitRule,
    identifier: string,
  ): Promise<RateLimitDecision> {
    const key = this.bucketKey(rule, identifier);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + rule.windowSeconds * 1000);

    try {
      const rows = await this.prisma.$queryRaw<CounterRow[]>`
        INSERT INTO "RateLimitCounter" ("key", "count", "expiresAt")
        VALUES (${key}, 1, ${expiresAt})
        ON CONFLICT ("key") DO UPDATE SET
          "count" = CASE
            WHEN "RateLimitCounter"."expiresAt" <= ${now} THEN 1
            ELSE "RateLimitCounter"."count" + 1
          END,
          "expiresAt" = CASE
            WHEN "RateLimitCounter"."expiresAt" <= ${now} THEN ${expiresAt}
            ELSE "RateLimitCounter"."expiresAt"
          END
        RETURNING "count", "expiresAt"
      `;

      const row = rows[0];

      if (!row) {
        return { allowed: true, retryAfterSeconds: 0 };
      }

      this.pruneExpired();

      return {
        allowed: row.count <= rule.limit,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((row.expiresAt.getTime() - now.getTime()) / 1000),
        ),
      };
    } catch (error) {
      this.logger.warn(
        `Rate limit store unavailable for ${rule.bucket}: ${(error as Error).message}`,
      );

      return { allowed: true, retryAfterSeconds: 0 };
    }
  }

  async enforce(
    rule: AuthRateLimitRule,
    identifiers: string[],
    response?: Response,
  ): Promise<void> {
    for (const identifier of identifiers) {
      const decision = await this.consume(rule, identifier);

      if (decision.allowed) {
        continue;
      }

      if (response) {
        response.setHeader('Retry-After', String(decision.retryAfterSeconds));
      }

      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts. Try again later.',
          retryAfterSeconds: decision.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private pruneExpired(): void {
    if (Math.random() >= PRUNE_PROBABILITY) {
      return;
    }

    void this.prisma
      .$executeRaw`DELETE FROM "RateLimitCounter" WHERE "expiresAt" <= ${new Date()}`
      .catch(() => undefined);
  }
}
