export type DatabaseTarget = {
  host: string;
  database: string;
};

export const REQUIRED_TEST_DATABASE = 'pharmacy_test_db';

export const LOCAL_DATABASE_HOSTS: readonly string[] = [
  'localhost',
  '127.0.0.1',
  '::1',
];

const POSTGRES_PROTOCOLS = ['postgresql:', 'postgres:'];

function readHostname(url: URL): string {
  return url.hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
}

function readDatabase(url: URL): string {
  try {
    return decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error('TEST_DATABASE_URL has a malformed database name');
  }
}

export function assertLocalTestDatabase(
  rawUrl: string | undefined,
): DatabaseTarget {
  if (!rawUrl) {
    throw new Error('TEST_DATABASE_URL is not set');
  }

  let url: URL;

  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid connection string');
  }

  if (!POSTGRES_PROTOCOLS.includes(url.protocol)) {
    throw new Error(
      `TEST_DATABASE_URL must be a PostgreSQL connection string, received "${url.protocol}"`,
    );
  }

  const host = readHostname(url);

  if (!LOCAL_DATABASE_HOSTS.includes(host)) {
    throw new Error(
      `Refusing non-local database host "${host}". Integration tests may only run against ${LOCAL_DATABASE_HOSTS.join(', ')}`,
    );
  }

  const database = readDatabase(url);

  if (database !== REQUIRED_TEST_DATABASE) {
    throw new Error(
      `Integration tests may only run against ${REQUIRED_TEST_DATABASE}, received "${database}"`,
    );
  }

  return { host, database };
}
