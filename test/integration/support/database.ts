import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../src/generated/prisma/client.js';
import { assertLocalTestDatabase } from './database-target.js';

export function createClient(): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL,
  });

  return new PrismaClient({ adapter });
}

export async function truncateAll(client: PrismaClient): Promise<void> {
  assertLocalTestDatabase(process.env.DATABASE_URL);

  const tables = await client.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `;

  if (tables.length === 0) {
    return;
  }

  const list = tables.map((table) => `"public"."${table.tablename}"`).join(', ');

  await client.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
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
