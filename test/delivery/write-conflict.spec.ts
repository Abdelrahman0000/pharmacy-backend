/**
 * Unit tests for DeliveryService#isWriteConflict.
 *
 * The delivery service retries a transaction when Postgres reports a
 * serialization failure. Prisma surfaces those in two shapes:
 *   - P2034 (write conflict / deadlock detected);
 *   - P2010 with a driver adapter error of kind TransactionWriteConflict
 *     (SQLSTATE 40001), which is what Prisma 7 + @prisma/adapter-pg returns.
 * Everything else must not be retried.
 */
import { Prisma } from '../../src/generated/prisma/client.js';
import { DeliveryService } from '../../src/delivery/delivery.service.js';

const service = new DeliveryService(
  {} as never,
  {} as never,
  {} as never,
  { get: () => 'test-secret' } as never,
);

const isWriteConflict = (error: unknown): boolean =>
  (
    service as unknown as { isWriteConflict: (error: unknown) => boolean }
  ).isWriteConflict(error);

const knownError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('test error', {
    code,
    clientVersion: '7.10.1',
    meta,
  });

describe('DeliveryService#isWriteConflict', () => {
  it('retries P2034', () => {
    expect(isWriteConflict(knownError('P2034'))).toBe(true);
  });

  it('retries P2010 carrying a TransactionWriteConflict driver adapter error', () => {
    const error = knownError('P2010', {
      driverAdapterError: { kind: 'TransactionWriteConflict' },
    });

    expect(isWriteConflict(error)).toBe(true);
  });

  it('retries P2010 when the conflict sits on a nested cause', () => {
    const error = knownError('P2010', {
      driverAdapterError: {
        kind: 'DriverAdapterError',
        cause: { kind: 'TransactionWriteConflict' },
      },
    });

    expect(isWriteConflict(error)).toBe(true);
  });

  it('retries P2010 when only the raw meta mentions the conflict', () => {
    const error = knownError('P2010', {
      message: 'could not serialize access (TransactionWriteConflict)',
    });

    expect(isWriteConflict(error)).toBe(true);
  });

  it('does not retry other known request errors', () => {
    expect(isWriteConflict(knownError('P2002'))).toBe(false);
    expect(isWriteConflict(knownError('P2025'))).toBe(false);
    expect(isWriteConflict(knownError('P2010', { code: '23505' }))).toBe(false);
  });

  it('does not retry errors that are not Prisma errors', () => {
    expect(isWriteConflict(new Error('boom'))).toBe(false);
    expect(isWriteConflict(null)).toBe(false);
    expect(isWriteConflict(undefined)).toBe(false);
    expect(isWriteConflict('P2034')).toBe(false);
  });
});
