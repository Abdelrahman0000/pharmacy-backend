import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { CartService } from '../../src/cart/cart.service.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  assignBranch,
  cairoDayOfWeek,
  createAddress,
  createBatch,
  createBranch,
  createBranchProduct,
  createInventory,
  createProduct,
  createRole,
  createUser,
  createZone,
  createZoneRate,
  daysFromNow,
  uniqueSuffix,
} from './support/factories.js';
import { cairoClockAt } from './support/clock.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const cart = new CartService(client);
const notifications = new NotificationsService(client);
const checkout = new CheckoutService(client, notifications, cairoClockAt(10, 0));
const orders = new OrdersService(client, notifications);

type Fixture = {
  branchA: number;
  branchB: number;
  productA: number;
  productB: number;
  zoneId: number;
  customerA: number;
  customerB: number;
  managerA: number;
  managerB: number;
  employeeA: number;
  employeeB: number;
  multiBranchManager: number;
  owner: number;
};

let fixture: Fixture;

async function buildFixture() {
  const customerRole = await createRole(prisma, 'CUSTOMER');
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const managerRole = await createRole(prisma, 'BRANCH_MANAGER');
  const multiManagerRole = await createRole(prisma, 'MULTI_BRANCH_MANAGER');
  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');

  const branchA = await createBranch(prisma);
  const branchB = await createBranch(prisma);
  const productA = await createProduct(prisma);
  const productB = await createProduct(prisma);
  await createBranchProduct(prisma, branchA.id, productA.id, {
    sellingPrice: '20.00',
  });
  await createBranchProduct(prisma, branchB.id, productB.id, {
    sellingPrice: '25.00',
  });

  const zone = await createZone(prisma);
  await createZoneRate(prisma, branchA.id, zone.id, {
    service: 'STANDARD',
    fee: '15.00',
  });
  await createZoneRate(prisma, branchB.id, zone.id, {
    service: 'STANDARD',
    fee: '15.00',
  });

  for (const branchId of [branchA.id, branchB.id]) {
    await prisma.branchSchedule.create({
      data: {
        branchId,
        dayOfWeek: cairoDayOfWeek(),
        opensAtMinutes: 0,
        closesAtMinutes: 1439,
        isClosed: false,
      },
    });
  }

  const batchA = await createBatch(prisma, productA.id, {
    expiryDate: daysFromNow(400),
  });
  const batchB = await createBatch(prisma, productB.id, {
    expiryDate: daysFromNow(400),
  });
  await createInventory(prisma, branchA.id, batchA.id, 50);
  await createInventory(prisma, branchB.id, batchB.id, 50);

  const customerA = await createUser(prisma, customerRole.id);
  const customerB = await createUser(prisma, customerRole.id);
  await createAddress(prisma, customerA.id, zone.id);
  await createAddress(prisma, customerB.id, zone.id);

  const managerA = await createUser(prisma, managerRole.id);
  const managerB = await createUser(prisma, managerRole.id);
  const employeeA = await createUser(prisma, employeeRole.id);
  const employeeB = await createUser(prisma, employeeRole.id);
  const multiBranchManager = await createUser(prisma, multiManagerRole.id);
  const owner = await createUser(prisma, ownerRole.id);

  await assignBranch(prisma, managerA.id, branchA.id);
  await assignBranch(prisma, managerB.id, branchB.id);
  await assignBranch(prisma, employeeA.id, branchA.id);
  await assignBranch(prisma, employeeB.id, branchB.id);
  await assignBranch(prisma, multiBranchManager.id, branchA.id);
  await assignBranch(prisma, multiBranchManager.id, branchB.id);

  fixture = {
    branchA: branchA.id,
    branchB: branchB.id,
    productA: productA.id,
    productB: productB.id,
    zoneId: zone.id,
    customerA: customerA.id,
    customerB: customerB.id,
    managerA: managerA.id,
    managerB: managerB.id,
    employeeA: employeeA.id,
    employeeB: employeeB.id,
    multiBranchManager: multiBranchManager.id,
    owner: owner.id,
  };
}

async function placeOrderIn(branch: 'A' | 'B') {
  const customerId = branch === 'A' ? fixture.customerA : fixture.customerB;
  const branchId = branch === 'A' ? fixture.branchA : fixture.branchB;
  const productId = branch === 'A' ? fixture.productA : fixture.productB;
  const address = await prisma.userAddress.findFirstOrThrow({
    where: { userId: customerId },
  });

  await cart.addItem(customerId, { branchId, productId, quantity: 2 });

  return checkout.checkout(customerId, `key-${uniqueSuffix()}`, {
    addressId: address.id,
    service: 'STANDARD',
    recipientName: 'Recipient',
    recipientPhone: '+201000000000',
  });
}

const FIXED_NOW = new Date('2026-06-17T09:00:00.000Z');

beforeEach(async () => {
  vi.useFakeTimers({
    now: FIXED_NOW,
    shouldAdvanceTime: true,
    toFake: ['Date'],
  });
  await truncateAll(prisma);
  await buildFixture();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('OrdersService access isolation', () => {
  it('lets the manager of the owning branch read the order', async () => {
    const order = await placeOrderIn('A');

    const found = await orders.findOne(fixture.managerA, order!.id);

    expect(found.id).toBe(order!.id);
    expect(found.branchId).toBe(fixture.branchA);
    expect(found.items).toHaveLength(1);
    expect(found.user.id).toBe(fixture.customerA);
  });

  it('hides an order from a manager of another branch', async () => {
    const order = await placeOrderIn('A');

    await expect(
      orders.findOne(fixture.managerB, order!.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('hides an order from an employee of another branch', async () => {
    const order = await placeOrderIn('A');

    await expect(
      orders.findOne(fixture.employeeB, order!.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await prisma.order.count()).toBe(1);
  });

  it('reports the same NotFound for a foreign order and an unknown order', async () => {
    const order = await placeOrderIn('A');

    const foreign = await orders
      .findOne(fixture.managerB, order!.id)
      .catch((error) => error);
    const unknown = await orders
      .findOne(fixture.managerB, 999_999)
      .catch((error) => error);

    expect(foreign).toBeInstanceOf(NotFoundException);
    expect(unknown).toBeInstanceOf(NotFoundException);
    expect(foreign.message).toBe(unknown.message);
  });

  it('throws NotFound for an unknown order id', async () => {
    await expect(orders.findOne(fixture.managerA, 999_999)).rejects.toThrow(
      'Order not found',
    );
  });

  it('refuses a customer reading another customer order', async () => {
    const order = await placeOrderIn('A');

    await expect(
      orders.findOne(fixture.customerB, order!.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses the customer who placed the order from reading it', async () => {
    const order = await placeOrderIn('A');

    await expect(
      orders.findOne(fixture.customerA, order!.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets the company owner read an order from any branch', async () => {
    const orderA = await placeOrderIn('A');
    const orderB = await placeOrderIn('B');

    const foundA = await orders.findOne(fixture.owner, orderA!.id);
    const foundB = await orders.findOne(fixture.owner, orderB!.id);

    expect(foundA.branchId).toBe(fixture.branchA);
    expect(foundB.branchId).toBe(fixture.branchB);
  });

  it('lets a multi branch manager read an order from either assigned branch', async () => {
    const orderA = await placeOrderIn('A');
    const orderB = await placeOrderIn('B');

    const foundA = await orders.findOne(fixture.multiBranchManager, orderA!.id);
    const foundB = await orders.findOne(fixture.multiBranchManager, orderB!.id);

    expect(foundA.id).toBe(orderA!.id);
    expect(foundB.id).toBe(orderB!.id);
  });

  it('hides the order once the branch assignment has ended', async () => {
    const order = await placeOrderIn('A');
    await prisma.userBranch.updateMany({
      where: { userId: fixture.managerA, branchId: fixture.branchA },
      data: { endedAt: new Date() },
    });

    await expect(
      orders.findOne(fixture.managerA, order!.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not list another branch orders', async () => {
    await placeOrderIn('A');
    await placeOrderIn('B');

    const seenByA = await orders.findAll(fixture.managerA, {
      page: 1,
      limit: 10,
    });
    const seenByB = await orders.findAll(fixture.managerB, {
      page: 1,
      limit: 10,
    });
    const seenByOwner = await orders.findAll(fixture.owner, {
      page: 1,
      limit: 10,
    });

    expect(seenByA.data.map((order) => order.branch.id)).toEqual([
      fixture.branchA,
    ]);
    expect(seenByB.data.map((order) => order.branch.id)).toEqual([
      fixture.branchB,
    ]);
    expect(seenByA.meta.total).toBe(1);
    expect(seenByB.meta.total).toBe(1);
    expect(seenByOwner.meta.total).toBe(2);
  });

  it('refuses an inactive user from reading an order', async () => {
    const order = await placeOrderIn('A');
    await prisma.user.update({
      where: { id: fixture.managerA },
      data: { isActive: false },
    });

    await expect(
      orders.findOne(fixture.managerA, order!.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
