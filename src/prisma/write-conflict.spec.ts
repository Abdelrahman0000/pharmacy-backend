import { Prisma } from '../generated/prisma/client.js';
import {
  isWriteConflictError,
  retryDelayMs,
  WRITE_CONFLICT_ATTEMPTS,
} from './write-conflict.js';

function knownError(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError('boom', {
    code,
    clientVersion: 'test',
    meta,
  });
}

describe('isWriteConflictError', () => {
  it('treats P2034 as a retryable write conflict', () => {
    expect(isWriteConflictError(knownError('P2034'))).toBe(true);
  });

  it('treats P2010 carrying a TransactionWriteConflict as a retryable write conflict', () => {
    const error = knownError('P2010', {
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: {
          originalCode: '40001',
          kind: 'TransactionWriteConflict',
        },
      },
    });

    expect(isWriteConflictError(error)).toBe(true);
  });

  it('rejects unrelated Prisma errors', () => {
    expect(isWriteConflictError(knownError('P2002'))).toBe(false);
    expect(isWriteConflictError(knownError('P2010', { message: 'syntax' }))).toBe(false);
    expect(isWriteConflictError(new Error('boom'))).toBe(false);
    expect(isWriteConflictError(null)).toBe(false);
  });
});

describe('retryDelayMs', () => {
  it('grows with the attempt and stays bounded', () => {
    expect(retryDelayMs(1)).toBeGreaterThanOrEqual(10);
    expect(retryDelayMs(1)).toBeLessThan(20);
    expect(retryDelayMs(8)).toBeGreaterThanOrEqual(250);
    expect(retryDelayMs(8)).toBeLessThanOrEqual(500);
  });

  it('retries a bounded number of times', () => {
    expect(WRITE_CONFLICT_ATTEMPTS).toBeGreaterThan(1);
    expect(WRITE_CONFLICT_ATTEMPTS).toBeLessThanOrEqual(10);
  });
});
