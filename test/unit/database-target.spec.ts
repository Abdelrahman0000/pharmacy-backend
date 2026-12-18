import { describe, expect, it } from 'vitest';

import {
  assertLocalTestDatabase,
  describeDatabaseTarget,
} from '../integration/support/database-target.js';

describe('assertLocalTestDatabase', () => {
  it('accepts a valid local PostgreSQL connection string', () => {
    expect(
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db',
      ),
    ).toEqual({ host: '127.0.0.1', database: 'pharmacy_test_db' });
  });

  it('accepts localhost', () => {
    expect(
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@localhost:5432/pharmacy_test_db',
      ),
    ).toEqual({ host: 'localhost', database: 'pharmacy_test_db' });
  });

  it('accepts 127.0.0.1', () => {
    expect(
      assertLocalTestDatabase('postgresql://127.0.0.1/pharmacy_test_db'),
    ).toEqual({ host: '127.0.0.1', database: 'pharmacy_test_db' });
  });

  it('accepts ::1', () => {
    expect(
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@[::1]:5432/pharmacy_test_db',
      ),
    ).toEqual({ host: '::1', database: 'pharmacy_test_db' });
  });

  it('rejects a remote hostname', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@db.example.com:5432/pharmacy_test_db',
      ),
    ).toThrow(/non-local database host "db\.example\.com"/);
  });

  it('rejects a public IP address', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@203.0.113.10:5432/pharmacy_test_db',
      ),
    ).toThrow(/non-local database host "203\.0\.113\.10"/);
  });

  it('rejects a hostname that only contains localhost', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@localhost.evil.com:5432/pharmacy_test_db',
      ),
    ).toThrow(/non-local database host "localhost\.evil\.com"/);

    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@evil-localhost:5432/pharmacy_test_db',
      ),
    ).toThrow(/non-local database host "evil-localhost"/);
  });

  it('rejects a local host with the wrong database name', () => {
    expect(() =>
      assertLocalTestDatabase('postgresql://localhost:5432/pharmacy_db'),
    ).toThrow(/may only run against pharmacy_test_db, received "pharmacy_db"/);
  });

  it('rejects an invalid connection string', () => {
    expect(() => assertLocalTestDatabase('not a connection string')).toThrow(
      /not a valid URL/,
    );
  });

  it('rejects a missing connection string', () => {
    expect(() => assertLocalTestDatabase(undefined)).toThrow(
      /connection string is not set/,
    );

    expect(() => assertLocalTestDatabase('')).toThrow(
      /connection string is not set/,
    );
  });

  it('rejects a non-PostgreSQL protocol', () => {
    expect(() =>
      assertLocalTestDatabase('mysql://localhost/pharmacy_test_db'),
    ).toThrow(/must be a PostgreSQL connection string/);
  });

  it('rejects a connection string with no database name', () => {
    expect(() =>
      assertLocalTestDatabase('postgresql://localhost:5432/'),
    ).toThrow(/may only run against pharmacy_test_db, received ""/);

    expect(() =>
      assertLocalTestDatabase('postgresql://localhost:5432'),
    ).toThrow(/may only run against pharmacy_test_db, received ""/);
  });

  it('rejects credentials that disguise a remote host', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://127.0.0.1@db.example.com:5432/pharmacy_test_db',
      ),
    ).toThrow(/non-local database host "db\.example\.com"/);
  });

  it('rejects a database name with extra path segments', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://localhost:5432/pharmacy_test_db/extra',
      ),
    ).toThrow(/received "pharmacy_test_db\/extra"/);
  });

  it('rejects a host query parameter that overrides the URL host', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?host=db.example.com',
      ),
    ).toThrow(/must not carry query parameters/);
  });

  it('rejects a hostaddr query parameter', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?hostaddr=203.0.113.10',
      ),
    ).toThrow(/must not carry query parameters/);
  });

  it('rejects a port query parameter', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?port=5432',
      ),
    ).toThrow(/must not carry query parameters/);

    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?port=6543',
      ),
    ).toThrow(/must not carry query parameters/);
  });

  it('rejects a user query parameter', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?user=root',
      ),
    ).toThrow(/must not carry query parameters/);
  });

  it('rejects any combination of query parameters', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?host=db.example.com&port=6543&user=root',
      ),
    ).toThrow(/must not carry query parameters/);
  });

  it('accepts a local URL that omits the port', () => {
    // The port is not part of the validated target, so pg may resolve it from
    // PGPORT. See pg-env-precedence.spec.ts for the measured behaviour.
    expect(
      assertLocalTestDatabase('postgresql://127.0.0.1/pharmacy_test_db'),
    ).toEqual({ host: '127.0.0.1', database: 'pharmacy_test_db' });
  });

  it('rejects a URL fragment', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db#db.example.com',
      ),
    ).toThrow(/must not carry a URL fragment/);
  });

  it('accepts a trailing question mark or hash with no content', () => {
    expect(
      assertLocalTestDatabase('postgresql://localhost:5432/pharmacy_test_db?'),
    ).toEqual({ host: 'localhost', database: 'pharmacy_test_db' });

    expect(
      assertLocalTestDatabase('postgresql://localhost:5432/pharmacy_test_db#'),
    ).toEqual({ host: 'localhost', database: 'pharmacy_test_db' });
  });

  it('rejects a percent-encoded extra database path segment', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://localhost:5432/pharmacy_test_db%2Fextra',
      ),
    ).toThrow(/received "pharmacy_test_db\/extra"/);
  });

  it('rejects a percent-encoded path traversal', () => {
    expect(() =>
      assertLocalTestDatabase(
        'postgresql://localhost:5432/pharmacy_test_db%2F..%2Fother',
      ),
    ).toThrow(/received "pharmacy_test_db\/\.\.\/other"/);
  });

  it('rejects a percent-encoded hostname that pg would decode', () => {
    // new URL() keeps the escape, pg-connection-string decodes it to localhost.
    // The mismatch is refused rather than silently treated as local.
    expect(() =>
      assertLocalTestDatabase('postgresql://%6cocalhost:5432/pharmacy_test_db'),
    ).toThrow(/non-local database host "%6cocalhost"/);
  });

  it('rejects an empty host', () => {
    expect(() =>
      assertLocalTestDatabase('postgresql:///pharmacy_test_db'),
    ).toThrow(/non-local database host ""/);
  });

  it('rejects a scheme variant that is not plain PostgreSQL', () => {
    expect(() =>
      assertLocalTestDatabase('postgresql+ssl://localhost/pharmacy_test_db'),
    ).toThrow(/must be a PostgreSQL connection string/);
  });

  it('accepts an upper case localhost', () => {
    expect(
      assertLocalTestDatabase('postgresql://LOCALHOST:5432/pharmacy_test_db'),
    ).toEqual({ host: 'localhost', database: 'pharmacy_test_db' });
  });
});

describe('describeDatabaseTarget', () => {
  it('renders host, port and database', () => {
    expect(
      describeDatabaseTarget(
        'postgresql://postgres:postgres@127.0.0.1:5433/pharmacy_test_db',
      ),
    ).toBe('127.0.0.1:5433/pharmacy_test_db');
  });

  it('defaults to port 5432 when none is given', () => {
    expect(
      describeDatabaseTarget('postgresql://localhost/pharmacy_test_db'),
    ).toBe('localhost:5432/pharmacy_test_db');
  });

  it('decodes the database name the same way the validator does', () => {
    expect(
      describeDatabaseTarget(
        'postgresql://postgres:postgres@localhost:5432/pharmacy%5Ftest%5Fdb',
      ),
    ).toBe('localhost:5432/pharmacy_test_db');
  });

  it('never includes credentials', () => {
    expect(
      describeDatabaseTarget(
        'postgresql://postgres:supersecret@localhost:5432/pharmacy_test_db',
      ),
    ).not.toContain('supersecret');
  });

  it('never echoes an undecodable pathname', () => {
    expect(
      describeDatabaseTarget('postgresql://localhost:5432/pharmacy%ZZdb'),
    ).toBe('localhost:5432/<malformed>');
  });

  it('handles unset and unparseable input', () => {
    expect(describeDatabaseTarget(undefined)).toBe('<unset>');
    expect(describeDatabaseTarget('not a url')).toBe('<unparseable>');
  });
});

describe('error messages never leak secrets', () => {
  const secrets = ['supersecret', 'sslsecret', 'tok_abc123', 'hunter2'];

  const messageFor = (url: string): string => {
    try {
      assertLocalTestDatabase(url);
    } catch (error) {
      return (error as Error).message;
    }

    throw new Error(`expected ${url} to be refused`);
  };

  it('never echoes query parameter values', () => {
    const urls = [
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?password=supersecret',
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?sslpassword=sslsecret',
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?access_token=tok_abc123',
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db?host=db.example.com&password=hunter2',
    ];

    for (const url of urls) {
      const message = messageFor(url);

      expect(message).toMatch(/must not carry query parameters/);

      for (const secret of secrets) {
        expect(message).not.toContain(secret);
      }
    }
  });

  it('never echoes fragment values', () => {
    const message = messageFor(
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db#password=supersecret',
    );

    expect(message).toMatch(/must not carry a URL fragment/);
    expect(message).not.toContain('supersecret');
  });

  it('never echoes userinfo from a non-local host', () => {
    const message = messageFor(
      'postgresql://postgres:supersecret@db.example.com:5432/pharmacy_test_db',
    );

    expect(message).toMatch(/non-local database host/);
    expect(message).not.toContain('supersecret');
  });

  it('never echoes userinfo from an unparseable string', () => {
    const message = messageFor('postgresql://postgres:supersecret@');

    expect(message).toMatch(/not a valid URL/);
    expect(message).not.toContain('supersecret');
  });

  it('never puts secrets into the target description', () => {
    const description = describeDatabaseTarget(
      'postgresql://postgres:supersecret@127.0.0.1:5432/pharmacy_test_db?sslpassword=sslsecret',
    );

    expect(description).toBe('127.0.0.1:5432/pharmacy_test_db');
    expect(description).not.toContain('supersecret');
    expect(description).not.toContain('sslsecret');
  });
});
