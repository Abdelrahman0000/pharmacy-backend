import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';

import { ROLE_NAMES } from '../src/auth/role-names.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

/**
 * Idempotent seed for roles and permissions.
 *
 * Authorization used to depend on the numeric ids of Role rows, which differ
 * between deployments. Roles and permissions are created here by name and code
 * so the same seed can run any number of times without duplicating rows.
 */

const ROLES: { name: string; description: string }[] = [
  { name: ROLE_NAMES.CUSTOMER, description: 'Storefront customer' },
  { name: ROLE_NAMES.EMPLOYEE, description: 'Branch employee' },
  { name: ROLE_NAMES.BRANCH_MANAGER, description: 'Manages a single branch' },
  {
    name: ROLE_NAMES.MULTI_BRANCH_MANAGER,
    description: 'Manages the branches assigned to them',
  },
  {
    name: ROLE_NAMES.COMPANY_OWNER,
    description: 'Full access across every branch',
  },
];

const JOB_TITLES: { name: string; description: string }[] = [
  {
    name: 'BRANCH_MANAGER',
    description: 'Branch manager',
  },
  {
    name: 'DELIVERY_AGENT',
    description: 'Delivery agent',
  },
];

const ALL_PERMISSIONS = [
  'APPROVE_PURCHASES',
  'APPROVE_STOCK_REQUESTS',
  'CANCEL_PURCHASES',
  'CANCEL_SALES',
  'CREATE_PURCHASES',
  'CREATE_SALES',
  'CREATE_SALES_RETURNS',
  'CREATE_STOCK_IN_REQUEST',
  'CREATE_STOCK_OUT_REQUEST',
  'MANAGE_BATCHES',
  'MANAGE_BRANCHES',
  'MANAGE_BRANCH_MANAGERS',
  'MANAGE_BRANCH_PRODUCTS',
  'MANAGE_DELIVERY',
  'MANAGE_EMPLOYEES',
  'MANAGE_CHATS',
  'MANAGE_ORDERS',
  'MANAGE_PRODUCTS',
  'MANAGE_SUPPLIERS',
  'PROCESS_DELIVERY_RETURNS',
  'REJECT_STOCK_REQUESTS',
  'REPLY_CHATS',
  'TRANSFER_STOCK',
  'UPDATE_PURCHASES',
  'VIEW_ALL_PRODUCTS',
  'VIEW_BATCHES',
  'VIEW_CHATS',
  'VIEW_INVENTORY_MOVEMENTS',
  'VIEW_ORDERS',
  'VIEW_PURCHASES',
  'VIEW_SALES',
  'VIEW_SALES_RETURNS',
  'VIEW_STOCK_REQUESTS',
  'VIEW_SUPPLIERS',
  'VIEW_USERS',
  'VIEW_USER_DETAILS',
];

const EMPLOYEE_PERMISSIONS = [
  'CREATE_PURCHASES',
  'CREATE_SALES',
  'CREATE_STOCK_IN_REQUEST',
  'CREATE_STOCK_OUT_REQUEST',
  'VIEW_ALL_PRODUCTS',
  'REPLY_CHATS',
  'VIEW_BATCHES',
  'VIEW_CHATS',
  'VIEW_INVENTORY_MOVEMENTS',
  'VIEW_ORDERS',
  'VIEW_PURCHASES',
  'VIEW_SALES',
  'VIEW_SALES_RETURNS',
  'VIEW_STOCK_REQUESTS',
  'VIEW_SUPPLIERS',
];

const BRANCH_MANAGER_PERMISSIONS = [
  ...EMPLOYEE_PERMISSIONS,
  'APPROVE_PURCHASES',
  'APPROVE_STOCK_REQUESTS',
  'CANCEL_SALES',
  'CREATE_SALES_RETURNS',
  'MANAGE_DELIVERY',
  'MANAGE_ORDERS',
  'REJECT_STOCK_REQUESTS',
  'UPDATE_PURCHASES',
  'VIEW_USER_DETAILS',
  'VIEW_USERS',
  'MANAGE_CHATS',
];

const MULTI_BRANCH_MANAGER_PERMISSIONS = [
  ...BRANCH_MANAGER_PERMISSIONS,
  'MANAGE_BRANCH_MANAGERS',
  'MANAGE_BRANCH_PRODUCTS',
  'MANAGE_EMPLOYEES',
  'MANAGE_BATCHES',
  'MANAGE_SUPPLIERS',
  'TRANSFER_STOCK',
];

const ROLE_PERMISSIONS: Record<string, string[]> = {
  [ROLE_NAMES.CUSTOMER]: [],
  [ROLE_NAMES.EMPLOYEE]: EMPLOYEE_PERMISSIONS,
  [ROLE_NAMES.BRANCH_MANAGER]: [
    ...BRANCH_MANAGER_PERMISSIONS,
    'MANAGE_EMPLOYEES',
  ],
  [ROLE_NAMES.MULTI_BRANCH_MANAGER]: MULTI_BRANCH_MANAGER_PERMISSIONS,
  [ROLE_NAMES.COMPANY_OWNER]: ALL_PERMISSIONS,
};

function labelFor(code: string): string {
  const words = code.toLowerCase().split('_');
  return (
    words[0].charAt(0).toUpperCase() +
    words[0].slice(1) +
    ' ' +
    words.slice(1).join(' ')
  );
}

const BRANCH_OPENING_MINUTES = 9 * 60;
const BRANCH_CLOSING_MINUTES = 23 * 60;

async function main() {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is required to seed roles and permissions');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });

  try {
    const roleIds = new Map<string, number>();

    for (const role of ROLES) {
      const row = await prisma.role.upsert({
        where: { name: role.name },
        create: { name: role.name, description: role.description },
        update: { description: role.description, isActive: true },
        select: { id: true },
      });
      roleIds.set(role.name, row.id);
    }

    for (const jobTitle of JOB_TITLES) {
      await prisma.jobTitle.upsert({
        where: { name: jobTitle.name },
        create: {
          name: jobTitle.name,
          description: jobTitle.description,
          isActive: true,
        },
        update: {
          description: jobTitle.description,
          isActive: true,
        },
        select: { id: true },
      });
    }

    const permissionIds = new Map<string, number>();

    for (const code of ALL_PERMISSIONS) {
      const row = await prisma.permission.upsert({
        where: { code },
        create: { code, name: labelFor(code) },
        update: { isActive: true },
        select: { id: true },
      });
      permissionIds.set(code, row.id);
    }

    let linked = 0;

    for (const [roleName, codes] of Object.entries(ROLE_PERMISSIONS)) {
      const roleId = roleIds.get(roleName);

      if (!roleId) {
        continue;
      }

      for (const code of codes) {
        const permissionId = permissionIds.get(code);

        if (!permissionId) {
          throw new Error(`Unknown permission code in the seed: ${code}`);
        }

        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId, permissionId } },
          create: { roleId, permissionId },
          update: {},
        });
        linked += 1;
      }

      await prisma.rolePermission.deleteMany({
        where: {
          roleId,
          ...(codes.length > 0
            ? { permissionId: { notIn: codes.map((code) => permissionIds.get(code)!) } }
            : {}),
        },
      });
    }

    const branches = await prisma.branch.findMany({ select: { id: true } });
    let schedules = 0;

    for (const branch of branches) {
      for (let dayOfWeek = 0; dayOfWeek <= 6; dayOfWeek += 1) {
        const existing = await prisma.branchSchedule.findFirst({
          where: { branchId: branch.id, dayOfWeek, date: null },
          select: { id: true },
        });

        if (existing) {
          continue;
        }

        await prisma.branchSchedule.create({
          data: {
            branchId: branch.id,
            dayOfWeek,
            opensAtMinutes: BRANCH_OPENING_MINUTES,
            closesAtMinutes: BRANCH_CLOSING_MINUTES,
          },
        });
        schedules += 1;
      }
    }

    console.log(
      `Seed complete: ${ROLES.length} roles, ${ALL_PERMISSIONS.length} permissions, ${JOB_TITLES.length} job titles, ${linked} role-permission links, ${schedules} branch schedules added for ${branches.length} branches.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
