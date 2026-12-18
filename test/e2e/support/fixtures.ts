import type { PrismaClient } from '../../../src/generated/prisma/client.js';

import { createTestUser, type TestUser } from './auth.js';
import { grantPermissions } from './database.js';
import {
  assignBranch,
  assignJobTitle,
  createAddress,
  createBatch,
  createBranch,
  createBranchProduct,
  createCartWithItem,
  createInventory,
  createOpenSchedule,
  createProduct,
  createZone,
  createZoneRate,
  daysFromNow,
} from '../../integration/support/factories.js';

export const PERMISSIONS = {
  VIEW_ORDERS: 'VIEW_ORDERS',
  MANAGE_ORDERS: 'MANAGE_ORDERS',
  MANAGE_DELIVERY: 'MANAGE_DELIVERY',
  PROCESS_DELIVERY_RETURNS: 'PROCESS_DELIVERY_RETURNS',
  MANAGE_BRANCHES: 'MANAGE_BRANCHES',
  MANAGE_BRANCH_MANAGERS: 'MANAGE_BRANCH_MANAGERS',
  MANAGE_EMPLOYEES: 'MANAGE_EMPLOYEES',
  MANAGE_PRODUCTS: 'MANAGE_PRODUCTS',
  VIEW_ALL_PRODUCTS: 'VIEW_ALL_PRODUCTS',
  MANAGE_BRANCH_PRODUCTS: 'MANAGE_BRANCH_PRODUCTS',
  VIEW_BATCHES: 'VIEW_BATCHES',
  MANAGE_BATCHES: 'MANAGE_BATCHES',
  VIEW_PURCHASES: 'VIEW_PURCHASES',
  CREATE_PURCHASES: 'CREATE_PURCHASES',
  UPDATE_PURCHASES: 'UPDATE_PURCHASES',
  APPROVE_PURCHASES: 'APPROVE_PURCHASES',
  CANCEL_PURCHASES: 'CANCEL_PURCHASES',
  VIEW_SUPPLIERS: 'VIEW_SUPPLIERS',
  MANAGE_SUPPLIERS: 'MANAGE_SUPPLIERS',
  VIEW_USERS: 'VIEW_USERS',
  VIEW_USER_DETAILS: 'VIEW_USER_DETAILS',
  VIEW_SALES: 'VIEW_SALES',
  CREATE_SALES: 'CREATE_SALES',
  VIEW_SALES_RETURNS: 'VIEW_SALES_RETURNS',
  CREATE_SALES_RETURNS: 'CREATE_SALES_RETURNS',
  CANCEL_SALES: 'CANCEL_SALES',
  CREATE_STOCK_IN_REQUEST: 'CREATE_STOCK_IN_REQUEST',
  CREATE_STOCK_OUT_REQUEST: 'CREATE_STOCK_OUT_REQUEST',
  VIEW_STOCK_REQUESTS: 'VIEW_STOCK_REQUESTS',
  APPROVE_STOCK_REQUESTS: 'APPROVE_STOCK_REQUESTS',
  REJECT_STOCK_REQUESTS: 'REJECT_STOCK_REQUESTS',
  TRANSFER_STOCK: 'TRANSFER_STOCK',
  VIEW_INVENTORY_MOVEMENTS: 'VIEW_INVENTORY_MOVEMENTS',
} as const;

export const ALL_PERMISSIONS: string[] = Object.values(PERMISSIONS);

export type BranchFixture = {
  branchId: number;
  branchName: string;
};

export async function seedBranch(
  prisma: PrismaClient,
  overrides: {
    isActive?: boolean;
    deliveryEnabled?: boolean;
    withSchedule?: boolean;
  } = {},
): Promise<BranchFixture> {
  const branch = await createBranch(prisma, {
    isActive: overrides.isActive ?? true,
    deliveryEnabled: overrides.deliveryEnabled ?? true,
  });

  if (overrides.withSchedule !== false) {
    await createOpenSchedule(prisma, branch.id);
  }

  return { branchId: branch.id, branchName: branch.name };
}

export type StockFixture = {
  productId: number;
  batchId: number;
  inventoryId: number;
  sellingPrice: string;
};

export async function seedStock(
  prisma: PrismaClient,
  branchId: number,
  overrides: {
    quantity?: number;
    reservedQuantity?: number;
    sellingPrice?: string;
    expiryInDays?: number;
    productIsActive?: boolean;
    branchProductAvailable?: boolean;
  } = {},
): Promise<StockFixture> {
  const product = await createProduct(prisma, {
    isActive: overrides.productIsActive ?? true,
  });

  await createBranchProduct(prisma, branchId, product.id, {
    sellingPrice: overrides.sellingPrice ?? '20.00',
    isAvailable: overrides.branchProductAvailable ?? true,
  });

  const batch = await createBatch(prisma, product.id, {
    expiryDate: daysFromNow(overrides.expiryInDays ?? 400),
  });

  const inventory = await createInventory(
    prisma,
    branchId,
    batch.id,
    overrides.quantity ?? 50,
    overrides.reservedQuantity ?? 0,
  );

  return {
    productId: product.id,
    batchId: batch.id,
    inventoryId: inventory.id,
    sellingPrice: overrides.sellingPrice ?? '20.00',
  };
}

export type CustomerFixture = TestUser & {
  zoneId: number;
  addressId: number;
};

export async function seedCustomer(
  prisma: PrismaClient,
  overrides: { withAddress?: boolean; zoneId?: number } = {},
): Promise<CustomerFixture> {
  const user = await createTestUser(prisma, 'CUSTOMER');
  const zone = overrides.zoneId ? { id: overrides.zoneId } : await createZone(prisma);

  const address =
    overrides.withAddress === false
      ? { id: 0 }
      : await createAddress(prisma, user.id, zone.id);

  return { ...user, zoneId: zone.id, addressId: address.id };
}

export type StaffFixture = TestUser & {
  branchId: number;
  branchName: string;
};

export async function seedStaff(
  prisma: PrismaClient,
  roleName: 'EMPLOYEE' | 'BRANCH_MANAGER' | 'MULTI_BRANCH_MANAGER' | 'COMPANY_OWNER',
  options: {
    permissions?: string[];
    branchId?: number;
    isActive?: boolean;
    isOnDuty?: boolean;
    assignBranch?: boolean;
  } = {},
): Promise<StaffFixture> {
  const user = await createTestUser(prisma, roleName, {
    isActive: options.isActive ?? true,
  });

  let branchId: number;
  let branchName: string;

  if (options.branchId !== undefined) {
    const existing = await prisma.branch.findUniqueOrThrow({
      where: { id: options.branchId },
      select: { id: true, name: true },
    });

    branchId = existing.id;
    branchName = existing.name;
  } else {
    const created = await seedBranch(prisma);

    branchId = created.branchId;
    branchName = created.branchName;
  }

  if (options.assignBranch !== false) {
    await assignBranch(prisma, user.id, branchId, options.isOnDuty ?? true);
  }

  if (options.permissions?.length) {
    await grantPermissions(prisma, user.roleId, options.permissions);
  }

  return { ...user, branchId, branchName };
}

export type DeliveryAgentFixture = TestUser & {
  branchId: number;
  jobTitleId: number;
};

export async function seedDeliveryAgent(
  prisma: PrismaClient,
  branchId: number,
  options: { isActive?: boolean; isOnDuty?: boolean; withJobTitle?: boolean } = {},
): Promise<DeliveryAgentFixture> {
  const user = await createTestUser(prisma, 'EMPLOYEE', {
    isActive: options.isActive ?? true,
  });

  const jobTitle = await prisma.jobTitle.upsert({
    where: { name: 'DELIVERY_AGENT' },
    create: { name: 'DELIVERY_AGENT', isActive: true },
    update: {},
    select: { id: true },
  });

  if (options.withJobTitle !== false) {
    await assignJobTitle(prisma, user.id, jobTitle.id);
  }

  await assignBranch(prisma, user.id, branchId, options.isOnDuty ?? true);

  return { ...user, branchId, jobTitleId: jobTitle.id };
}

export type DeliverySetup = {
  branchId: number;
  branchName: string;
  zoneId: number;
  customer: CustomerFixture;
  stock: StockFixture;
};

export async function seedDeliverySetup(
  prisma: PrismaClient,
  options: {
    services?: ('STANDARD' | 'EXPRESS' | 'SUPER_EXPRESS' | 'SCHEDULED')[];
    quantity?: number;
    expiryInDays?: number;
    sellingPrice?: string;
  } = {},
): Promise<DeliverySetup> {
  const branch = await seedBranch(prisma);
  const zone = await createZone(prisma);

  for (const service of options.services ?? ['STANDARD']) {
    await createZoneRate(prisma, branch.branchId, zone.id, { service });
  }

  const customer = await seedCustomer(prisma, { zoneId: zone.id });
  const stock = await seedStock(prisma, branch.branchId, {
    quantity: options.quantity ?? 50,
    expiryInDays: options.expiryInDays ?? 400,
    sellingPrice: options.sellingPrice,
  });

  return {
    branchId: branch.branchId,
    branchName: branch.branchName,
    zoneId: zone.id,
    customer,
    stock,
  };
}

export async function seedCart(
  prisma: PrismaClient,
  userId: number,
  branchId: number,
  productId: number,
  quantity: number,
) {
  return createCartWithItem(prisma, userId, branchId, productId, quantity);
}
