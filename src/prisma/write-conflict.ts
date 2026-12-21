import { ServiceUnavailableException } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client.js';

export const WRITE_CONFLICT_ATTEMPTS = 5;

const RETRY_BASE_DELAY_MS = 10;
const RETRY_MAX_DELAY_MS = 250;

/**
 * Postgres serialization failures reach Prisma in two shapes: P2034, and P2010
 * carrying a TransactionWriteConflict driver adapter error (SQLSTATE 40001).
 * Both mean the transaction can be retried safely.
 */
export function isWriteConflictError(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }

  if (error.code === 'P2034') {
    return true;
  }

  if (error.code !== 'P2010') {
    return false;
  }

  const meta = error.meta as Record<string, unknown> | undefined;

  if (!meta) {
    return false;
  }

  const kinds: string[] = [];
  const collect = (value: unknown) => {
    if (!value || typeof value !== 'object') {
      return;
    }

    const kind = (value as { kind?: unknown }).kind;

    if (typeof kind === 'string') {
      kinds.push(kind);
    }

    collect((value as { cause?: unknown }).cause);
  };

  collect(meta.driverAdapterError);
  collect(meta);

  if (kinds.includes('TransactionWriteConflict')) {
    return true;
  }

  try {
    return JSON.stringify(meta).includes('TransactionWriteConflict');
  } catch {
    return false;
  }
}

/**
 * Concurrent transactions that collide would otherwise retry in lockstep and
 * collide again, so each retry waits a jittered, exponentially growing delay.
 */
export function retryDelayMs(attempt: number): number {
  const exponential = Math.min(
    RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
    RETRY_MAX_DELAY_MS,
  );

  return exponential + Math.floor(Math.random() * exponential);
}

export async function waitBeforeRetry(attempt: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, retryDelayMs(attempt));
  });
}

export function writeConflictExhausted(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'The request conflicted with concurrent changes. Please try again.',
  );
}
