import { afterEach, describe, expect, it } from 'vitest';

import { createClient, truncateAll } from '../integration/support/database.js';

const originalUrl = process.env.DATABASE_URL;

afterEach(() => {
  if (originalUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalUrl;
  }
});

describe('truncateAll target binding', () => {
  it('refuses a client it did not create', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db';

    await expect(truncateAll({} as never)).rejects.toThrow(
      /this client was not created by createClient\(\)/,
    );
  });

  it('refuses when DATABASE_URL diverges from the validated target', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db';
    const client = createClient();

    try {
      process.env.DATABASE_URL =
        'postgresql://postgres:postgres@localhost:5432/pharmacy_test_db';

      await expect(truncateAll(client)).rejects.toThrow(
        /DATABASE_URL changed since this client was created \(127\.0\.0\.1:5432\/pharmacy_test_db -> localhost:5432\/pharmacy_test_db\)/,
      );
    } finally {
      await client.$disconnect();
    }
  });

  it('refuses when DATABASE_URL becomes non-local after the client was created', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db';
    const client = createClient();

    try {
      process.env.DATABASE_URL =
        'postgresql://postgres:postgres@db.example.com:5432/pharmacy_test_db';

      await expect(truncateAll(client)).rejects.toThrow(
        /non-local database host "db\.example\.com"/,
      );
    } finally {
      await client.$disconnect();
    }
  });

  it('refuses when only the port changed', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db';
    const client = createClient();

    try {
      process.env.DATABASE_URL =
        'postgresql://postgres:postgres@127.0.0.1:5433/pharmacy_test_db';

      await expect(truncateAll(client)).rejects.toThrow(
        /DATABASE_URL changed since this client was created \(127\.0\.0\.1:5432\/pharmacy_test_db -> 127\.0\.0\.1:5433\/pharmacy_test_db\)/,
      );
    } finally {
      await client.$disconnect();
    }
  });

  it('refuses when only the credentials changed', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/pharmacy_test_db';
    const client = createClient();

    try {
      process.env.DATABASE_URL =
        'postgresql://postgres:different@127.0.0.1:5432/pharmacy_test_db';

      await expect(truncateAll(client)).rejects.toThrow(
        /DATABASE_URL changed since this client was created \(credentials differ for 127\.0\.0\.1:5432\/pharmacy_test_db\)/,
      );
    } finally {
      await client.$disconnect();
    }
  });

  it('never echoes credentials in the refusal message', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:supersecret@127.0.0.1:5432/pharmacy_test_db';
    const client = createClient();

    try {
      process.env.DATABASE_URL =
        'postgresql://postgres:anothersecret@127.0.0.1:5432/pharmacy_test_db';

      await expect(truncateAll(client)).rejects.toThrow(
        /^(?!.*secret).*credentials differ.*$/s,
      );
    } finally {
      await client.$disconnect();
    }
  });

  it('refuses to build a client for a remote host', () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@db.example.com:5432/pharmacy_test_db';

    expect(() => createClient()).toThrow(
      /non-local database host "db\.example\.com"/,
    );
  });
});
