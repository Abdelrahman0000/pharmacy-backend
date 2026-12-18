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
    throw new Error(
      'The integration database connection string has a malformed database name',
    );
  }
}

export function describeDatabaseTarget(rawUrl: string | undefined): string {
  if (!rawUrl) {
    return '<unset>';
  }

  let url: URL;

  try {
    url = new URL(rawUrl);
  } catch {
    return '<unparseable>';
  }

  const host = readHostname(url) || '<none>';
  const port = url.port || '5432';

  let database: string;

  try {
    database = readDatabase(url);
  } catch {
    database = url.pathname.slice(1) || '<none>';
  }

  return `${host}:${port}/${database}`;
}

export function assertLocalTestDatabase(
  rawUrl: string | undefined,
): DatabaseTarget {
  if (!rawUrl) {
    throw new Error('The integration database connection string is not set');
  }

  let url: URL;

  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(
      'The integration database connection string is not a valid URL',
    );
  }

  if (!POSTGRES_PROTOCOLS.includes(url.protocol)) {
    throw new Error(
      `The integration database connection string must be a PostgreSQL connection string, received "${url.protocol}"`,
    );
  }

  // pg-connection-string copies every search param onto the config and lets
  // ?host= win over the URL hostname, so a validated URL is not the URL pg
  // connects to once a query string is present. Nothing here needs one.
  if (url.search !== '') {
    throw new Error(
      `The integration database connection string must not carry query parameters, received "${url.search}"`,
    );
  }

  if (url.hash !== '') {
    throw new Error(
      `The integration database connection string must not carry a URL fragment, received "${url.hash}"`,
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
