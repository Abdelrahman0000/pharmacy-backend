import type { PrismaClient } from '../../../src/generated/prisma/client.js';

let sequence = 0;

export function nextId(): number {
  sequence += 1;
  return sequence;
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${nextId().toString(36)}`;
}

export function cairoDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function cairoMinutes(date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));

  return Number(values.hour) * 60 + Number(values.minute);
}

export function cairoDayOfWeek(date = new Date()): number {
  return new Date(`${cairoDateString(date)}T00:00:00.000Z`).getUTCDay();
}

export function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

export function dateOnly(days: number): string {
  return daysFromNow(days).toISOString().slice(0, 10);
}

export async function createRole(prisma: PrismaClient, name: string, isActive = true) {
  return prisma.role.create({ data: { name, isActive }, select: { id: true, name: true } });
}

export async function createUser(
  prisma: PrismaClient,
  roleId: number,
  overrides: Partial<{
    name: string;
    email: string;
    phone: string;
    password: string;
    isActive: boolean;
    isEmailVerified: boolean;
  }> = {},
) {
  const suffix = uniqueSuffix();

  return prisma.user.create({
    data: {
      name: overrides.name ?? `User ${suffix}`,
      email: overrides.email ?? `user-${suffix}@example.com`,
      phone: overrides.phone ?? `+2010${Math.floor(1000000 + Math.random() * 8999999)}`,
      password: overrides.password ?? '$argon2id$placeholder',
      isActive: overrides.isActive ?? true,
      isEmailVerified: overrides.isEmailVerified ?? true,
      roleId,
    },
  });
}

export async function createBranch(
  prisma: PrismaClient,
  overrides: Partial<{
    name: string;
    isActive: boolean;
    deliveryEnabled: boolean;
    scheduledCapacityPerWindow: number;
  }> = {},
) {
  return prisma.branch.create({
    data: {
      name: overrides.name ?? `Branch ${uniqueSuffix()}`,
      address: 'Cairo',
      isActive: overrides.isActive ?? true,
      deliveryEnabled: overrides.deliveryEnabled ?? true,
      scheduledCapacityPerWindow: overrides.scheduledCapacityPerWindow ?? 0,
    },
  });
}

export async function createProduct(
  prisma: PrismaClient,
  overrides: Partial<{
    name: string;
    barcode: string | null;
    isActive: boolean;
    requiresPrescription: boolean;
    activeIngredient: string;
    dosageForm: string;
    manufacturer: string;
    strength: string;
  }> = {},
) {
  const suffix = uniqueSuffix();

  return prisma.product.create({
    data: {
      name: overrides.name ?? `Product ${suffix}`,
      activeIngredient: overrides.activeIngredient ?? 'Paracetamol',
      barcode: overrides.barcode === undefined ? `BC-${suffix}` : overrides.barcode,
      dosageForm: overrides.dosageForm ?? 'Tablet',
      manufacturer: overrides.manufacturer ?? 'Acme',
      strength: overrides.strength ?? '500mg',
      isActive: overrides.isActive ?? true,
      requiresPrescription: overrides.requiresPrescription ?? false,
    },
  });
}

export async function createCategory(
  prisma: PrismaClient,
  overrides: Partial<{
    key: string;
    nameAr: string;
    nameEn: string;
    sortOrder: number;
    isActive: boolean;
  }> = {},
) {
  const suffix = uniqueSuffix();

  return prisma.category.create({
    data: {
      key: overrides.key ?? `category-${suffix}`,
      nameAr: overrides.nameAr ?? `قسم ${suffix}`,
      nameEn: overrides.nameEn ?? `Category ${suffix}`,
      sortOrder: overrides.sortOrder ?? 0,
      isActive: overrides.isActive ?? true,
    },
  });
}

export async function linkCategories(
  prisma: PrismaClient,
  productId: number,
  categoryIds: number[],
) {
  if (categoryIds.length === 0) {
    return;
  }

  await prisma.productCategory.createMany({
    data: categoryIds.map((categoryId) => ({ productId, categoryId })),
  });
}

export async function createBranchProduct(
  prisma: PrismaClient,
  branchId: number,
  productId: number,
  overrides: Partial<{ sellingPrice: string; isAvailable: boolean }> = {},
) {
  return prisma.branchProduct.create({
    data: {
      branchId,
      productId,
      sellingPrice: overrides.sellingPrice ?? '10.00',
      isAvailable: overrides.isAvailable ?? true,
    },
  });
}

export async function createBatch(
  prisma: PrismaClient,
  productId: number,
  overrides: Partial<{ batchNumber: string; expiryDate: Date }> = {},
) {
  return prisma.batch.create({
    data: {
      productId,
      batchNumber: overrides.batchNumber ?? `B-${uniqueSuffix()}`,
      expiryDate: overrides.expiryDate ?? daysFromNow(365),
    },
  });
}

export async function createInventory(
  prisma: PrismaClient,
  branchId: number,
  batchId: number,
  quantity: number,
  reservedQuantity = 0,
) {
  return prisma.inventory.create({
    data: { branchId, batchId, quantity, reservedQuantity },
  });
}

export async function createSupplier(prisma: PrismaClient, isActive = true) {
  return prisma.supplier.create({
    data: {
      name: `Supplier ${uniqueSuffix()}`,
      email: `supplier-${uniqueSuffix()}@example.com`,
      phone: `+202${Math.floor(1000000 + Math.random() * 8999999)}`,
      isActive,
    },
  });
}

export async function createZone(prisma: PrismaClient, isActive = true) {
  const suffix = uniqueSuffix();

  return prisma.deliveryZone.create({
    data: {
      governorate: 'Cairo',
      city: `City ${suffix}`,
      name: `Zone ${suffix}`,
      isActive,
    },
  });
}

export async function createAddress(
  prisma: PrismaClient,
  userId: number,
  zoneId: number,
  isPrimary = true,
) {
  return prisma.userAddress.create({
    data: {
      userId,
      zoneId,
      street: 'Tahrir',
      buildingNumber: '1',
      latitude: '30.0444196',
      longitude: '31.2357116',
      isPrimary,
    },
  });
}

export async function createZoneRate(
  prisma: PrismaClient,
  branchId: number,
  zoneId: number,
  overrides: Partial<{
    service: 'STANDARD' | 'EXPRESS' | 'SUPER_EXPRESS' | 'SCHEDULED';
    fee: string;
    minMinutes: number | null;
    maxMinutes: number | null;
    isActive: boolean;
  }> = {},
) {
  return prisma.branchZoneRate.create({
    data: {
      branchId,
      zoneId,
      service: overrides.service ?? 'STANDARD',
      fee: overrides.fee ?? '15.00',
      minMinutes: overrides.minMinutes === undefined ? 20 : overrides.minMinutes,
      maxMinutes: overrides.maxMinutes === undefined ? 45 : overrides.maxMinutes,
      isActive: overrides.isActive ?? true,
    },
  });
}

export async function createOpenSchedule(prisma: PrismaClient, branchId: number) {
  return prisma.branchSchedule.create({
    data: {
      branchId,
      dayOfWeek: cairoDayOfWeek(),
      opensAtMinutes: 0,
      closesAtMinutes: 1439,
      isClosed: false,
    },
  });
}

export async function createJobTitle(prisma: PrismaClient, name: string, isActive = true) {
  return prisma.jobTitle.create({ data: { name, isActive }, select: { id: true } });
}

export async function assignJobTitle(prisma: PrismaClient, userId: number, jobTitleId: number) {
  return prisma.userJobTitle.create({
    data: { userId, jobTitleId, isPrimary: true },
  });
}

export async function assignBranch(
  prisma: PrismaClient,
  userId: number,
  branchId: number,
  isOnDuty = true,
) {
  return prisma.userBranch.create({
    data: { userId, branchId, isOnDuty },
  });
}

export async function createCartWithItem(
  prisma: PrismaClient,
  userId: number,
  branchId: number,
  productId: number,
  quantity: number,
) {
  const cart = await prisma.cart.create({ data: { userId, branchId } });

  await prisma.cartItem.create({ data: { cartId: cart.id, productId, quantity } });

  return cart;
}
