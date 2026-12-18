import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../src/generated/prisma/client.js';
import {
  assertLocalTestDatabase,
  describeDatabaseTarget,
} from './database-target.js';

const clientConnections = new WeakMap<PrismaClient, string>();

export function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL ?? '';

  assertLocalTestDatabase(connectionString);

  const adapter = new PrismaPg({ connectionString });
  const client = new PrismaClient({ adapter });

  clientConnections.set(client, connectionString);

  return client;
}

function assertClientMatchesValidatedTarget(client: PrismaClient): void {
  const connectionString = clientConnections.get(client);

  if (connectionString === undefined) {
    throw new Error(
      'Refusing to truncate: this client was not created by createClient()',
    );
  }

  const current = process.env.DATABASE_URL ?? '';

  assertLocalTestDatabase(current);

  if (current !== connectionString) {
    const before = describeDatabaseTarget(connectionString);
    const after = describeDatabaseTarget(current);

    throw new Error(
      before === after
        ? `Refusing to truncate: DATABASE_URL changed since this client was created (credentials differ for ${before})`
        : `Refusing to truncate: DATABASE_URL changed since this client was created (${before} -> ${after})`,
    );
  }
}

export async function truncateAll(client: PrismaClient): Promise<void> {
  assertClientMatchesValidatedTarget(client);

  const tables = await client.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `;

  if (tables.length === 0) {
    return;
  }

  const list = tables
    .map((table) => `"public"."${table.tablename}"`)
    .join(', ');

  assertClientMatchesValidatedTarget(client);

  await client.$executeRawUnsafe(
    `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`,
  );
}

export async function seedRoles(client: PrismaClient) {
  const names = [
    'CUSTOMER',
    'DRIVER',
    'EMPLOYEE',
    'BRANCH_MANAGER',
    'MULTI_BRANCH_MANAGER',
    'COMPANY_OWNER',
  ];

  const roles: Record<string, { id: number }> = {};

  for (const name of names) {
    roles[name] = await client.role.create({
      data: { name, description: `${name} role` },
      select: { id: true },
    });
  }

  return roles;
}

export async function grantPermissions(
  client: PrismaClient,
  roleId: number,
  codes: string[],
) {
  for (const code of codes) {
    const permission = await client.permission.upsert({
      where: { code },
      create: { code, name: code },
      update: {},
    });

    await client.rolePermission.upsert({
      where: {
        roleId_permissionId: { roleId, permissionId: permission.id },
      },
      create: { roleId, permissionId: permission.id },
      update: {},
    });
  }
}
