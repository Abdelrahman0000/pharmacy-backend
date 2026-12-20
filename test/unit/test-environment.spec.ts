import { globSync } from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  applyTestDatabaseUrl,
  loadTestEnvironment,
  resolveTestDatabaseUrl,
  TEST_ENV_FILE,
} from '../integration/support/test-environment.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

const validUrl =
  'postgresql://postgres:from-file@127.0.0.1:5432/pharmacy_test_db';

const tempDirectories: string[] = [];

function writeEnvFile(contents: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'pharmacy-test-env-'));
  const envPath = join(directory, TEST_ENV_FILE);

  writeFileSync(envPath, contents);
  tempDirectories.push(directory);

  return envPath;
}

afterEach(() => {
  while (tempDirectories.length > 0) {
    rmSync(tempDirectories.pop() as string, { recursive: true, force: true });
  }
});

describe('resolveTestDatabaseUrl', () => {
  it('reads TEST_DATABASE_URL from .env.test when the environment does not set it', () => {
    const envPath = writeEnvFile(`TEST_DATABASE_URL=${validUrl}\n`);

    expect(resolveTestDatabaseUrl({ env: {}, envPath })).toBe(validUrl);
  });

  it('lets an exported TEST_DATABASE_URL win over .env.test', () => {
    const exported = 'postgresql://postgres:from-shell@127.0.0.1:5432/pharmacy_test_db';
    const envPath = writeEnvFile(`TEST_DATABASE_URL=${validUrl}\n`);

    expect(
      resolveTestDatabaseUrl({ env: { TEST_DATABASE_URL: exported }, envPath }),
    ).toBe(exported);
  });

  it('loads the rest of .env.test without overwriting exported values', () => {
    const envPath = writeEnvFile(
      `JWT_SECRET=from-file\nRESEND_API_KEY=from-file-key\nTEST_DATABASE_URL=${validUrl}\n`,
    );
    const env: NodeJS.ProcessEnv = { JWT_SECRET: 'from-shell' };

    loadTestEnvironment({ env, envPath });

    expect(env.JWT_SECRET).toBe('from-shell');
    expect(env.RESEND_API_KEY).toBe('from-file-key');
    expect(env.TEST_DATABASE_URL).toBe(validUrl);
  });

  it('fails clearly when neither the environment nor .env.test sets a URL', () => {
    const envPath = writeEnvFile('JWT_SECRET=from-file\n');

    expect(() => resolveTestDatabaseUrl({ env: {}, envPath })).toThrow(
      new RegExp(
        `TEST_DATABASE_URL is not set\\. Export it, or declare it in \\.env\\.test`,
      ),
    );
    expect(() => resolveTestDatabaseUrl({ env: {}, envPath })).toThrow(
      /only run against pharmacy_test_db on localhost/,
    );
  });

  it('fails clearly when .env.test does not exist', () => {
    const envPath = join(tmpdir(), 'pharmacy-test-env-absent', TEST_ENV_FILE);

    expect(() => resolveTestDatabaseUrl({ env: {}, envPath })).toThrow(
      /TEST_DATABASE_URL is not set/,
    );
  });

  it('treats a blank value as unset instead of falling back to a default', () => {
    const envPath = writeEnvFile('TEST_DATABASE_URL=\n');

    expect(() => resolveTestDatabaseUrl({ env: {}, envPath })).toThrow(
      /TEST_DATABASE_URL is not set/,
    );
  });
});

describe('applyTestDatabaseUrl', () => {
  it('binds DATABASE_URL and TEST_DATABASE_URL to the same validated target', () => {
    const envPath = writeEnvFile(`TEST_DATABASE_URL=${validUrl}\n`);
    const env: NodeJS.ProcessEnv = {};

    const resolved = applyTestDatabaseUrl({ env, envPath });

    expect(resolved).toBe(validUrl);
    expect(env.TEST_DATABASE_URL).toBe(validUrl);
    expect(env.DATABASE_URL).toBe(validUrl);
  });

  it('refuses a URL with query parameters and leaves DATABASE_URL untouched', () => {
    const envPath = writeEnvFile(
      'TEST_DATABASE_URL=postgresql://postgres:secret@127.0.0.1:5432/pharmacy_test_db?host=db.example.com\n',
    );
    const env: NodeJS.ProcessEnv = { DATABASE_URL: 'untouched' };

    expect(() => applyTestDatabaseUrl({ env, envPath })).toThrow(
      /must not carry query parameters/,
    );
    expect(env.DATABASE_URL).toBe('untouched');
  });

  it('refuses the development database and leaves DATABASE_URL untouched', () => {
    const envPath = writeEnvFile(
      'TEST_DATABASE_URL=postgresql://postgres:secret@127.0.0.1:5432/pharmacy_db\n',
    );
    const env: NodeJS.ProcessEnv = { DATABASE_URL: 'untouched' };

    expect(() => applyTestDatabaseUrl({ env, envPath })).toThrow(
      /may only run against pharmacy_test_db, received "pharmacy_db"/,
    );
    expect(env.DATABASE_URL).toBe('untouched');
  });

  it('refuses a non-local host', () => {
    const envPath = writeEnvFile(
      'TEST_DATABASE_URL=postgresql://postgres:secret@db.example.com:5432/pharmacy_test_db\n',
    );

    expect(() => applyTestDatabaseUrl({ env: {}, envPath })).toThrow(
      /non-local database host "db\.example\.com"/,
    );
  });

  it('never puts credentials into the failure message', () => {
    const envPath = writeEnvFile(
      'TEST_DATABASE_URL=postgresql://postgres:supersecret@127.0.0.1:5432/pharmacy_test_db?sslpassword=alsosecret\n',
    );

    expect(() => applyTestDatabaseUrl({ env: {}, envPath })).toThrow(
      /^(?!.*secret).*$/s,
    );
  });
});

describe('test entry points', () => {
  const entryPoints = [
    'test/integration/support/setup.ts',
    'test/setup-e2e.ts',
    'test/global-setup.ts',
  ];

  it('all resolve the database through the shared resolver', () => {
    for (const entryPoint of entryPoints) {
      const source = readFileSync(join(repositoryRoot, entryPoint), 'utf8');

      expect(source, entryPoint).toContain('applyTestDatabaseUrl');
      expect(source, entryPoint).toContain('test-environment.js');
    }
  });

  it('none carry a hardcoded credential fallback', () => {
    for (const entryPoint of entryPoints) {
      const source = readFileSync(join(repositoryRoot, entryPoint), 'utf8');

      expect(source, entryPoint).not.toMatch(/postgres:[^@\s]*@/);
      expect(source, entryPoint).not.toMatch(/TEST_DATABASE_URL\s*\?\?/);
      expect(source, entryPoint).not.toMatch(/DATABASE_URL\s*\?\?/);
    }
  });

  it('integration and E2E resolve the same target for the same configuration', () => {
    const envPath = writeEnvFile(`TEST_DATABASE_URL=${validUrl}\n`);

    const integrationEnv: NodeJS.ProcessEnv = {};
    const e2eEnv: NodeJS.ProcessEnv = {};

    applyTestDatabaseUrl({ env: integrationEnv, envPath });
    applyTestDatabaseUrl({ env: e2eEnv, envPath });

    expect(integrationEnv.DATABASE_URL).toBe(e2eEnv.DATABASE_URL);
    expect(integrationEnv.TEST_DATABASE_URL).toBe(e2eEnv.TEST_DATABASE_URL);
  });
});

describe('E2E test discovery', () => {
  const e2eConfig = readFileSync(
    join(repositoryRoot, 'vitest.config.e2e.ts'),
    'utf8',
  );

  function configuredInclude(): string {
    const match = e2eConfig.match(/include:\s*\[([^\]]+)\]/);

    if (!match) {
      throw new Error('vitest.config.e2e.ts declares no include pattern');
    }

    return match[1].replace(/['"\s]/g, '');
  }

  it('discovers every .e2e-spec.ts file in test/e2e', () => {
    const discovered = globSync(configuredInclude(), {
      cwd: repositoryRoot,
    }).sort();

    const onDisk = globSync('test/e2e/**/*.e2e-spec.ts', {
      cwd: repositoryRoot,
    }).sort();

    expect(onDisk.length).toBeGreaterThanOrEqual(11);
    expect(discovered).toEqual(onDisk);
  });

  it('declares global setup and setup files so the database is ready before specs run', () => {
    expect(e2eConfig).toMatch(/globalSetup:\s*\[/);
    expect(e2eConfig).toMatch(/setupFiles:\s*\[/);
  });

  it('keeps sequential execution', () => {
    expect(e2eConfig).toMatch(/fileParallelism:\s*false/);
  });
});
