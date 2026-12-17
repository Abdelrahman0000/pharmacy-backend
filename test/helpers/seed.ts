/**
 * Seed helpers for the e2e suite.
 *
 * Everything here talks straight to the database through the app's own
 * PrismaService, using the real models and enum values from
 * `prisma/schema.prisma`. Nothing in this file changes application behaviour:
 * the rows are built the same way checkout, order assignment and branch
 * management build them, so the delivery endpoints see realistic data.
 *
 * The two fixtures most specs need are:
 *   - `seedBase()`   two branches, a zone, products, stock, rates, one user per
 *                    role and two customer addresses;
 *   - `createReadyOrder()`  a READY_FOR_DELIVERY order with reserved
 *                    allocations and a WAITING_DRIVER delivery row.
 */
import * as argon2 from 'argon2';

import type { PrismaService } from '../../src/prisma/prisma.service.js';
import {
  ALL_PERMISSIONS,
  DIAGNOSTIC_GRANTS,
  ROLE_PERMISSIONS,
  SQL_SEED_GRANTS,
  type RoleName,
} from './rbac.js';

export type { RoleName } from './rbac.js';

/** The password every seeded account has. */
export const TEST_PASSWORD = 'Passw0rd!Test';

/** The only job title the delivery code references by name. */
export const DELIVERY_AGENT = 'DELIVERY_AGENT';

let seq = 0;

/** Unique suffix so repeated seeds never collide on email/phone. */
export const uniq = () => `${Date.now()}-${++seq}`;

/** Empties every table except the migration history. */
export async function resetDatabase(prisma: PrismaService) {
  const tables = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
  );

  if (tables.length === 0) {
    return;
  }

  const list = tables.map((t) => `"${t.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`,
  );
}

/**
 * Roles, permissions and the role-permission links, plus the DELIVERY_AGENT job
 * title. `SQL_SEED=1` also applies the final permission matrix, `DIAGNOSTIC=1`
 * adds the wider set used while diagnosing a gap.
 */
export async function seedRbac(prisma: PrismaService) {
  const roleIds = new Map<RoleName, number>();

  for (const name of Object.keys(ROLE_PERMISSIONS) as RoleName[]) {
    const role = await prisma.role.create({ data: { name } });
    roleIds.set(name, role.id);
  }

  const permissionIds = new Map<string, number>();

  for (const code of ALL_PERMISSIONS) {
    const permission = await prisma.permission.create({
      data: { code, name: code },
    });
    permissionIds.set(code, permission.id);
  }

  const link = async (role: RoleName, code: string) => {
    let permissionId = permissionIds.get(code);

    if (!permissionId) {
      const created = await prisma.permission.create({
        data: { code, name: code },
      });
      permissionId = created.id;
      permissionIds.set(code, permissionId);
    }

    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: roleIds.get(role)!,
          permissionId,
        },
      },
      update: {},
      create: { roleId: roleIds.get(role)!, permissionId },
    });
  };

  for (const [role, codes] of Object.entries(ROLE_PERMISSIONS)) {
    for (const code of codes) {
      await link(role as RoleName, code);
    }
  }

  if (process.env.SQL_SEED === '1') {
    for (const [code, roles] of Object.entries(SQL_SEED_GRANTS)) {
      for (const role of roles) {
        await link(role, code);
      }
    }
  }

  if (process.env.DIAGNOSTIC === '1') {
    for (const [code, roles] of Object.entries(DIAGNOSTIC_GRANTS)) {
      for (const role of roles) {
        await link(role, code);
      }
    }
  }

  const jobTitle = await prisma.jobTitle.create({
    data: { name: DELIVERY_AGENT, description: 'Delivery agent' },
  });

  return { roleIds, permissionIds, jobTitleId: jobTitle.id };
}

export async function grantPermission(
  prisma: PrismaService,
  role: RoleName,
  code: string,
) {
  const roleRow = await prisma.role.findUniqueOrThrow({
    where: { name: role },
  });
  const permission = await prisma.permission.upsert({
    where: { code },
    update: {},
    create: { code, name: code },
  });

  await prisma.rolePermission.upsert({
    where: {
      roleId_permissionId: {
        roleId: roleRow.id,
        permissionId: permission.id,
      },
    },
    update: {},
    create: { roleId: roleRow.id, permissionId: permission.id },
  });
}

export async function revokePermission(
  prisma: PrismaService,
  role: RoleName,
  code: string,
) {
  const roleRow = await prisma.role.findUniqueOrThrow({
    where: { name: role },
  });
  const permission = await prisma.permission.findUnique({
    where: { code },
  });

  if (!permission) {
    return;
  }

  await prisma.rolePermission.deleteMany({
    where: { roleId: roleRow.id, permissionId: permission.id },
  });
}

export async function createUser(
  prisma: PrismaService,
  passwordHash: string,
  opts: {
    name: string;
    email: string;
    phone: string;
    role: RoleName;
    isActive?: boolean;
    isEmailVerified?: boolean;
    jobTitle?: string | null;
    jobTitleIsActive?: boolean;
    jobTitleEnded?: boolean;
    branches?: { branchId: number; isOnDuty?: boolean; endedAt?: Date | null }[];
  },
) {
  const role = await prisma.role.findUniqueOrThrow({
    where: { name: opts.role },
  });

  const user = await prisma.user.create({
    data: {
      name: opts.name,
      email: opts.email,
      phone: opts.phone,
      password: passwordHash,
      roleId: role.id,
      isActive: opts.isActive ?? true,
      isEmailVerified: opts.isEmailVerified ?? true,
    },
  });

  if (opts.jobTitle) {
    const title = await prisma.jobTitle.upsert({
      where: { name: opts.jobTitle },
      update:
        opts.jobTitleIsActive === undefined
          ? {}
          : { isActive: opts.jobTitleIsActive },
      create: {
        name: opts.jobTitle,
        isActive: opts.jobTitleIsActive ?? true,
      },
    });

    await prisma.userJobTitle.create({
      data: {
        userId: user.id,
        jobTitleId: title.id,
        isPrimary: true,
        endedAt: opts.jobTitleEnded ? new Date() : null,
      },
    });
  }

  for (const branch of opts.branches ?? []) {
    await prisma.userBranch.create({
      data: {
        userId: user.id,
        branchId: branch.branchId,
        isOnDuty: branch.isOnDuty ?? false,
        endedAt: branch.endedAt ?? null,
      },
    });
  }

  return user;
}

export function tokenFor(jwt: { signAsync: (p: unknown) => Promise<string> }, userId: number) {
  return jwt.signAsync({ sub: userId });
}

export function createBranch(
  prisma: PrismaService,
  opts: { name: string; deliveryEnabled?: boolean; isActive?: boolean },
) {
  return prisma.branch.create({
    data: {
      name: opts.name,
      address: `${opts.name} address`,
      deliveryEnabled: opts.deliveryEnabled ?? true,
      isActive: opts.isActive ?? true,
      scheduledCapacityPerWindow: 20,
    },
  });
}

export function createZone(
  prisma: PrismaService,
  opts: {
    governorate: string;
    city: string;
    name: string;
    isActive?: boolean;
  },
) {
  return prisma.deliveryZone.create({
    data: {
      governorate: opts.governorate,
      city: opts.city,
      name: opts.name,
      isActive: opts.isActive ?? true,
    },
  });
}

export async function createProduct(
  prisma: PrismaService,
  opts: {
    name: string;
    branchId: number;
    sellingPrice?: number;
    isAvailable?: boolean;
    isActive?: boolean;
  },
) {
  const product = await prisma.product.create({
    data: {
      name: opts.name,
      activeIngredient: 'Paracetamol',
      dosageForm: 'Tablet',
      manufacturer: 'Test Pharma',
      strength: '500mg',
      isActive: opts.isActive ?? true,
      requiresPrescription: false,
    },
  });

  await prisma.branchProduct.create({
    data: {
      branchId: opts.branchId,
      productId: product.id,
      sellingPrice: opts.sellingPrice ?? 50,
      isAvailable: opts.isAvailable ?? true,
    },
  });

  return product;
}

export async function seedStock(
  prisma: PrismaService,
  opts: {
    branchId: number;
    productId: number;
    batchNumber: string;
    quantity: number;
    expiryDate?: Date;
    reservedQuantity?: number;
  },
) {
  const batch = await prisma.batch.create({
    data: {
      productId: opts.productId,
      batchNumber: opts.batchNumber,
      expiryDate:
        opts.expiryDate ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    },
  });

  const inventory = await prisma.inventory.create({
    data: {
      branchId: opts.branchId,
      batchId: batch.id,
      quantity: opts.quantity,
      reservedQuantity: opts.reservedQuantity ?? 0,
    },
  });

  return { batch, inventory };
}

/**
 * Seeds an order exactly the way checkout + orders.markReady leave it, so the
 * delivery endpoints see realistic rows (reserved allocations, a delivery row).
 */
export async function seedOrder(
  prisma: PrismaService,
  opts: {
    userId: number;
    branchId: number;
    status?: string;
    service?: 'STANDARD' | 'EXPRESS';
    paymentStatus?: 'PENDING' | 'COLLECTED';
    lines: {
      productId: number;
      batchId: number;
      inventoryId: number;
      quantity: number;
      unitPrice?: number;
    }[];
    withDelivery?: boolean;
    deliveryStatus?: string;
    totalAmount?: number;
    addressSnapshot?: Record<string, unknown>;
  },
) {
  const subtotal = opts.lines.reduce(
    (sum, line) => sum + (line.unitPrice ?? 50) * line.quantity,
    0,
  );
  const deliveryFee = 25;
  const totalAmount = opts.totalAmount ?? subtotal + deliveryFee;
  const now = new Date();

  const order = await prisma.order.create({
    data: {
      orderNumber: `ORD-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      userId: opts.userId,
      branchId: opts.branchId,
      status: (opts.status ?? 'READY_FOR_DELIVERY') as never,
      service: (opts.service ?? 'STANDARD') as never,
      paymentMethod: 'CASH_ON_DELIVERY',
      paymentStatus: (opts.paymentStatus ?? 'PENDING') as never,
      subtotal,
      deliveryFee,
      discountAmount: 0,
      totalAmount,
      estimatedMinMinutes: 30,
      estimatedMaxMinutes: 60,
      prepareFromAt: now,
      prepareByAt: new Date(now.getTime() + 30 * 60_000),
      recipientName: 'Recipient',
      recipientPhone: '+201000000999',
      addressSnapshot: (opts.addressSnapshot ?? {
        zone: { governorate: 'Menoufia', city: 'Shebin', name: 'Zone' },
        street: 'Test Street',
        buildingNumber: '1',
      }) as never,
      idempotencyKey: `seed-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
      requestHash: 'seed',
    },
  });

  for (const line of opts.lines) {
    const orderItem = await prisma.orderItem.create({
      data: {
        orderId: order.id,
        productId: line.productId,
        productNameSnapshot: 'Seeded product',
        quantity: line.quantity,
        unitPrice: line.unitPrice ?? 50,
        totalPrice: (line.unitPrice ?? 50) * line.quantity,
      },
    });

    await prisma.orderItemAllocation.create({
      data: {
        orderItemId: orderItem.id,
        inventoryId: line.inventoryId,
        quantity: line.quantity,
        status: 'RESERVED',
      },
    });

    await prisma.inventory.update({
      where: { id: line.inventoryId },
      data: { reservedQuantity: { increment: line.quantity } },
    });
  }

  if (opts.withDelivery ?? true) {
    await prisma.delivery.create({
      data: {
        orderId: order.id,
        status: (opts.deliveryStatus ?? 'WAITING_DRIVER') as never,
      },
    });
  }

  return prisma.order.findUniqueOrThrow({
    where: { id: order.id },
    include: {
      items: { include: { allocations: true } },
      delivery: true,
    },
  });
}

/** A ready-to-deliver order in the given branch, with a WAITING_DRIVER delivery. */
export async function createReadyOrder(
  prisma: PrismaService,
  opts: {
    branchId: number;
    userId: number;
    productId: number;
    quantity?: number;
    unitPrice?: number;
    status?: string;
    withDelivery?: boolean;
  },
) {
  const inventory = await prisma.inventory.findFirstOrThrow({
    where: { branchId: opts.branchId, batch: { productId: opts.productId } },
  });

  return seedOrder(prisma, {
    userId: opts.userId,
    branchId: opts.branchId,
    status: opts.status ?? 'READY_FOR_DELIVERY',
    withDelivery: opts.withDelivery ?? true,
    lines: [
      {
        productId: opts.productId,
        batchId: inventory.batchId,
        inventoryId: inventory.id,
        quantity: opts.quantity ?? 2,
        unitPrice: opts.unitPrice ?? 50,
      },
    ],
  });
}

export type Base = {
  branch1Id: number;
  branch2Id: number;
  zoneId: number;
  productAId: number;
  productBId: number;
  customerAId: number;
  customerBId: number;
  customerAToken: string;
  customerBToken: string;
  employeeAToken: string;
  employeeBToken: string;
  managerAToken: string;
  managerBToken: string;
  adminToken: string;
  employeeAId: number;
  employeeBId: number;
  managerAId: number;
  managerBId: number;
  addressAId: number;
  addressBId: number;
};

/**
 * The standard world: two branches, a zone, two products with stock in both
 * branches, a delivery rate per branch, one account per role and two customer
 * addresses. Requires `seedRbac()` to have run first.
 */
export async function seedBase(
  prisma: PrismaService,
  jwt: { signAsync: (p: unknown) => Promise<string> },
): Promise<Base> {
  const passwordHash = await argon2.hash(TEST_PASSWORD);

  const branch1 = await createBranch(prisma, { name: 'Branch 1' });
  const branch2 = await createBranch(prisma, { name: 'Branch 2' });

  const zone = await createZone(prisma, {
    governorate: 'Menoufia',
    city: 'Shebin',
    name: 'Zone 1',
  });

  const productA = await createProduct(prisma, {
    name: 'Product A',
    branchId: branch1.id,
    sellingPrice: 50,
  });
  const productB = await createProduct(prisma, {
    name: 'Product B',
    branchId: branch1.id,
    sellingPrice: 80,
  });

  await prisma.branchProduct.create({
    data: { branchId: branch2.id, productId: productA.id, sellingPrice: 50 },
  });
  await prisma.branchProduct.create({
    data: { branchId: branch2.id, productId: productB.id, sellingPrice: 80 },
  });

  for (const branchId of [branch1.id, branch2.id]) {
    for (const productId of [productA.id, productB.id]) {
      await seedStock(prisma, {
        branchId,
        productId,
        batchNumber: `B-${branchId}-${productId}`,
        quantity: 500,
      });
    }
  }

  // Standard delivery rate for both branches.
  for (const branchId of [branch1.id, branch2.id]) {
    await prisma.branchZoneRate.create({
      data: {
        branchId,
        zoneId: zone.id,
        service: 'STANDARD',
        fee: 25,
        minMinutes: 30,
        maxMinutes: 60,
      },
    });
  }

  const mk = async (
    name: string,
    role: RoleName,
    phone: string,
    branches: { branchId: number; isOnDuty?: boolean }[] = [],
  ) => {
    const user = await createUser(prisma, passwordHash, {
      name,
      email: `${name.replace(/\s+/g, '-').toLowerCase()}-${uniq()}@test.local`,
      phone,
      role,
      branches,
    });

    return { user, token: await tokenFor(jwt, user.id) };
  };

  const customerA = await mk('Customer A', 'CUSTOMER', '+201000001001');
  const customerB = await mk('Customer B', 'CUSTOMER', '+201000001002');
  const employeeA = await mk('Employee A', 'EMPLOYEE', '+201000001003', [
    { branchId: branch1.id, isOnDuty: true },
  ]);
  const employeeB = await mk('Employee B', 'EMPLOYEE', '+201000001004', [
    { branchId: branch2.id, isOnDuty: true },
  ]);
  const managerA = await mk('Manager A', 'BRANCH_MANAGER', '+201000001005', [
    { branchId: branch1.id, isOnDuty: true },
  ]);
  const managerB = await mk('Manager B', 'BRANCH_MANAGER', '+201000001006', [
    { branchId: branch2.id, isOnDuty: true },
  ]);
  const admin = await mk('Admin', 'COMPANY_OWNER', '+201000001007');

  const addressA = await prisma.userAddress.create({
    data: {
      userId: customerA.user.id,
      zoneId: zone.id,
      label: 'HOME',
      street: 'Street A',
      buildingNumber: '1',
      latitude: 30.5,
      longitude: 31.0,
      isPrimary: true,
    },
  });
  const addressB = await prisma.userAddress.create({
    data: {
      userId: customerB.user.id,
      zoneId: zone.id,
      label: 'HOME',
      street: 'Street B',
      buildingNumber: '2',
      latitude: 30.6,
      longitude: 31.1,
      isPrimary: true,
    },
  });

  return {
    branch1Id: branch1.id,
    branch2Id: branch2.id,
    zoneId: zone.id,
    productAId: productA.id,
    productBId: productB.id,
    customerAId: customerA.user.id,
    customerBId: customerB.user.id,
    customerAToken: customerA.token,
    customerBToken: customerB.token,
    employeeAToken: employeeA.token,
    employeeBToken: employeeB.token,
    managerAToken: managerA.token,
    managerBToken: managerB.token,
    adminToken: admin.token,
    employeeAId: employeeA.user.id,
    employeeBId: employeeB.user.id,
    managerAId: managerA.user.id,
    managerBId: managerB.user.id,
    addressAId: addressA.id,
    addressBId: addressB.id,
  };
}
