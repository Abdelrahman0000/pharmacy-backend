import { createRequire } from 'node:module';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface ResolvedConnection {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
}

interface PgClient {
  connectionParameters: ResolvedConnection;
}

// pg ships no types of its own and the repo has no @types/pg, so the shape we
// rely on is declared here. Only the constructor is used, and it never opens a
// socket: ConnectionParameters is computed eagerly, the connection is not.
const nodeRequire = createRequire(import.meta.url);
const { Client } = nodeRequire('pg') as {
  Client: new (config: { connectionString: string }) => PgClient;
};

const PG_VARS = [
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGHOSTADDR',
] as const;

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of PG_VARS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of PG_VARS) {
    const value = saved[key];

    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

const resolve = (connectionString: string): ResolvedConnection =>
  new Client({ connectionString }).connectionParameters;

describe('pg environment variable precedence', () => {
  it('reads host, port and database from the connection string', () => {
    expect(
      resolve('postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db'),
    ).toMatchObject({
      host: '127.0.0.1',
      port: 5432,
      database: 'pharmacy_test_db',
      user: 'postgres',
    });
  });

  it('PGHOST cannot override a host present in the connection string', () => {
    process.env.PGHOST = 'db.example.com';

    expect(resolve('postgresql://127.0.0.1:5432/pharmacy_test_db').host).toBe(
      '127.0.0.1',
    );
  });

  it('PGHOST would win only if the connection string carried no host', () => {
    process.env.PGHOST = 'db.example.com';

    expect(resolve('postgresql:///pharmacy_test_db').host).toBe(
      'db.example.com',
    );
  });

  it('PGDATABASE cannot override the database in the connection string', () => {
    process.env.PGDATABASE = 'some_other_db';

    expect(
      resolve('postgresql://127.0.0.1:5432/pharmacy_test_db').database,
    ).toBe('pharmacy_test_db');
  });

  it('PGHOSTADDR has no effect at all', () => {
    process.env.PGHOSTADDR = '203.0.113.10';

    expect(resolve('postgresql://127.0.0.1:5432/pharmacy_test_db').host).toBe(
      '127.0.0.1',
    );
  });

  it('PGPORT cannot override an explicit port', () => {
    process.env.PGPORT = '6543';

    expect(resolve('postgresql://127.0.0.1:5432/pharmacy_test_db').port).toBe(
      5432,
    );
  });

  it('PGPORT does override the port when the connection string omits one', () => {
    process.env.PGPORT = '6543';

    expect(resolve('postgresql://127.0.0.1/pharmacy_test_db').port).toBe(6543);
  });

  it('PGUSER overrides identity only when the connection string carries none', () => {
    process.env.PGUSER = 'root';

    expect(resolve('postgresql://127.0.0.1:5432/pharmacy_test_db').user).toBe(
      'root',
    );

    expect(
      resolve('postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db')
        .user,
    ).toBe('postgres');
  });
});
