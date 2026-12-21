import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { DeliveryService } from '../../src/delivery/delivery.service.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { CartService } from '../../src/cart/cart.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import type { EmailService } from '../../src/email/email.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { Clock } from '../../src/common/clock.js';
import { createClient, truncateAll } from './support/database.js';
import {
  assignBranch,
  assignJobTitle,
  cairoDayOfWeek,
  createAddress,
  createBatch,
  createBranch,
  createBranchProduct,
  createInventory,
  createJobTitle,
  createProduct,
  createRole,
  createUser,
  createZone,
  createZoneRate,
  daysFromNow,
  uniqueSuffix,
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;

const emailStub = {
  sendDeliveryOtpEmail: vi.fn().mockResolvedValue(undefined),
  sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
} as unknown as EmailService;

const notifications = new NotificationsService(client);
const delivery = new DeliveryService(
  client,
  new InventoryService(client),
  emailStub,
  new ConfigService({ DELIVERY_OTP_SECRET: process.env.DELIVERY_OTP_SECRET }),
  notifications,
);
const cart = new CartService(client);
const checkout = new CheckoutService(client, notifications, new Clock());

const FIXED_NOW = new Date('2026-06-17T09:00:00.000Z');

type Fixture = {
  customerId: number;
  zoneId: number;
  addressId: number;
  productId: number;
  branchA: number;
  branchB: number;
};

let fixture: Fixture;

beforeEach(async () => {
  vi.useFakeTimers({ now: FIXED_NOW, shouldAdvanceTime: true, toFake: ['Date'] });
  await truncateAll(prisma);

  const customerRole = await createRole(prisma, 'CUSTOMER');
  const customer = await createUser(prisma, customerRole.id);
  const zone = await createZone(prisma);
  const address = await createAddress(prisma, customer.id, zone.id);
  const product = await createProduct(prisma);

  const branchA = await createBranch(prisma);
  const branchB = await createBranch(prisma);
  await createBranchProduct(prisma, branchA.id, product.id, { sellingPrice: '10.00' });
  await createBranchProduct(prisma, branchB.id, product.id, { sellingPrice: '12.00' });
  await createZoneRate(prisma, branchA.id, zone.id, { service: 'STANDARD', fee: '10.00', minMinutes: 30, maxMinutes: 60 });
  await createZoneRate(prisma, branchB.id, zone.id, { service: 'STANDARD', fee: '8.00', minMinutes: 20, maxMinutes: 40 });

  const batchA = await createBatch(prisma, product.id, { expiryDate: daysFromNow(300) });
  const batchB = await createBatch(prisma, product.id, { expiryDate: daysFromNow(300) });
  await createInventory(prisma, branchA.id, batchA.id, 10);
  await createInventory(prisma, branchB.id, batchB.id, 10);

  fixture = {
    customerId: customer.id,
    zoneId: zone.id,
    addressId: address.id,
    productId: product.id,
    branchA: branchA.id,
    branchB: branchB.id,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await prisma.$disconnect();
});

function recommend(items = [{ productId: fixture.productId, quantity: 2 }], addressId = fixture.addressId) {
  return delivery.findBranchRecommendations(fixture.customerId, { addressId, items });
}

describe('DeliveryService.findBranchRecommendations', () => {
  it('recommends the branch with the shortest delivery window', async () => {
    const result = await recommend();

    expect(result.hasAvailableBranch).toBe(true);
    expect(result.recommendedBranch?.branchId).toBe(fixture.branchB);
    expect(result.alternatives.map((branch) => branch.branchId)).toEqual([fixture.branchA]);
    expect(result.unavailableBranches).toEqual([]);
    expect(result.zoneId).toBe(fixture.zoneId);
  });

  it('prices the recommended items with the branch selling price', async () => {
    const result = await recommend([{ productId: fixture.productId, quantity: 3 }]);

    const recommended = result.recommendedBranch!;
    expect(recommended.availableItems).toHaveLength(1);
    expect(Number(recommended.availableItems[0].unitPrice)).toBe(12);
    expect(recommended.availableItems[0].totalPrice).toBe(36);
    expect(recommended.services[0].type).toBe('STANDARD');
    expect(Number(recommended.services[0].fee)).toBe(8);
  });

  it('merges duplicate product lines before checking availability', async () => {
    const result = await recommend([
      { productId: fixture.productId, quantity: 6 },
      { productId: fixture.productId, quantity: 6 },
    ]);

    expect(result.hasAvailableBranch).toBe(false);
    const branchB = result.unavailableBranches.find((branch) => branch.branchId === fixture.branchB)!;
    expect(branchB.missingItems[0]).toEqual({
      productId: fixture.productId,
      requestedQuantity: 12,
      availableQuantity: 10,
    });
  });

  it('subtracts reserved stock from availability', async () => {
    await prisma.inventory.updateMany({ where: { branchId: fixture.branchB }, data: { reservedQuantity: 9 } });

    const result = await recommend([{ productId: fixture.productId, quantity: 2 }]);

    expect(result.recommendedBranch?.branchId).toBe(fixture.branchA);
    const branchB = result.unavailableBranches.find((branch) => branch.branchId === fixture.branchB)!;
    expect(branchB.missingItems[0].availableQuantity).toBe(1);
  });

  it('ignores expired batches when computing availability', async () => {
    await prisma.inventory.updateMany({ where: { branchId: fixture.branchA }, data: { quantity: 20 } });
    const expired = await createBatch(prisma, fixture.productId, { expiryDate: daysFromNow(-1) });
    await createInventory(prisma, fixture.branchB, expired.id, 100);

    const result = await recommend([{ productId: fixture.productId, quantity: 15 }]);

    expect(result.recommendedBranch?.branchId).toBe(fixture.branchA);
    const branchB = result.unavailableBranches.find((branch) => branch.branchId === fixture.branchB)!;
    expect(branchB.missingItems[0].availableQuantity).toBe(10);
  });

  it('reports a branch that no longer sells the product as unable to fulfil', async () => {
    await prisma.branchProduct.updateMany({
      where: { branchId: fixture.branchB },
      data: { isAvailable: false },
    });

    const result = await recommend();

    expect(result.recommendedBranch?.branchId).toBe(fixture.branchA);
    expect(result.unavailableBranches.map((branch) => branch.branchId)).toContain(fixture.branchB);
  });

  it('excludes branches that have no active rate for the zone', async () => {
    await prisma.branchZoneRate.updateMany({
      where: { branchId: fixture.branchB },
      data: { isActive: false },
    });

    const result = await recommend();

    expect(result.recommendedBranch?.branchId).toBe(fixture.branchA);
    expect(result.alternatives).toEqual([]);
  });

  it('excludes branches that are not delivery enabled', async () => {
    await prisma.branch.update({ where: { id: fixture.branchB }, data: { deliveryEnabled: false } });

    const result = await recommend();

    expect(result.recommendedBranch?.branchId).toBe(fixture.branchA);
    expect(result.alternatives).toEqual([]);
  });

  it('rejects an address that belongs to another customer', async () => {
    const otherCustomer = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );
    const foreignAddress = await createAddress(prisma, otherCustomer.id, fixture.zoneId);

    await expect(recommend(undefined, foreignAddress.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects an inactive delivery zone', async () => {
    await prisma.deliveryZone.update({ where: { id: fixture.zoneId }, data: { isActive: false } });

    await expect(recommend()).rejects.toThrow('Delivery zone is not active');
  });

  it('offers EXPRESS only when a driver is free', async () => {
    await createZoneRate(prisma, fixture.branchA, fixture.zoneId, {
      service: 'EXPRESS',
      fee: '30.00',
      minMinutes: 10,
      maxMinutes: 20,
    });

    const withoutDriver = await recommend();
    const branchAWithoutDriver = [...(withoutDriver.recommendedBranch ? [withoutDriver.recommendedBranch] : []), ...withoutDriver.alternatives]
      .find((branch) => branch.branchId === fixture.branchA)!;
    expect(branchAWithoutDriver.services.map((service) => service.type)).toEqual(['STANDARD']);

    const driverRole = await createRole(prisma, 'DRIVER');
    const driver = await createUser(prisma, driverRole.id);
    const jobTitle = await createJobTitle(prisma, 'DELIVERY_AGENT');
    await assignJobTitle(prisma, driver.id, jobTitle.id);
    await assignBranch(prisma, driver.id, fixture.branchA);

    const withDriver = await recommend();
    const branchAWithDriver = [...(withDriver.recommendedBranch ? [withDriver.recommendedBranch] : []), ...withDriver.alternatives]
      .find((branch) => branch.branchId === fixture.branchA)!;
    expect(branchAWithDriver.services.map((service) => service.type).sort()).toEqual(['EXPRESS', 'STANDARD']);
  });

  it('withdraws EXPRESS once every driver is already committed to an express order', async () => {
    await createZoneRate(prisma, fixture.branchA, fixture.zoneId, {
      service: 'EXPRESS',
      fee: '30.00',
      minMinutes: 10,
      maxMinutes: 20,
    });
    const driverRole = await createRole(prisma, 'DRIVER');
    const driver = await createUser(prisma, driverRole.id);
    const jobTitle = await createJobTitle(prisma, 'DELIVERY_AGENT');
    await assignJobTitle(prisma, driver.id, jobTitle.id);
    await assignBranch(prisma, driver.id, fixture.branchA);

    const customerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } });
    await prisma.order.create({
      data: {
        orderNumber: `ORD-${uniqueSuffix()}`,
        userId: fixture.customerId,
        branchId: fixture.branchA,
        service: 'EXPRESS',
        subtotal: '10.00',
        deliveryFee: '30.00',
        totalAmount: '40.00',
        prepareFromAt: new Date(),
        prepareByAt: new Date(),
        recipientName: 'Recipient',
        recipientPhone: '+201000000000',
        addressSnapshot: { street: 'Tahrir' },
        idempotencyKey: `key-${uniqueSuffix()}`,
        requestHash: 'hash',
      },
    });

    const result = await recommend();
    const branchA = [...(result.recommendedBranch ? [result.recommendedBranch] : []), ...result.alternatives]
      .find((branch) => branch.branchId === fixture.branchA)!;

    expect(branchA.services.map((service) => service.type)).toEqual(['STANDARD']);
    expect(customerRole.id).toBeTypeOf('number');
  });

  it('ignores SUPER_EXPRESS rates because only STANDARD and EXPRESS are offered', async () => {
    await prisma.branchZoneRate.deleteMany({ where: { branchId: fixture.branchA } });
    await createZoneRate(prisma, fixture.branchA, fixture.zoneId, {
      service: 'SUPER_EXPRESS',
      fee: '50.00',
      minMinutes: 5,
      maxMinutes: 10,
    });

    const result = await recommend();

    expect(result.recommendedBranch?.branchId).toBe(fixture.branchB);
    expect(result.unavailableBranches).toEqual([]);
    const allBranches = [...(result.recommendedBranch ? [result.recommendedBranch] : []), ...result.alternatives];
    expect(allBranches.some((branch) => branch.branchId === fixture.branchA)).toBe(false);
  });

  it('returns no recommendation when no branch can fulfil the order', async () => {
    await prisma.inventory.updateMany({ data: { quantity: 0 } });

    const result = await recommend();

    expect(result.hasAvailableBranch).toBe(false);
    expect(result.recommendedBranch).toBeNull();
    expect(result.alternatives).toEqual([]);
    expect(result.unavailableBranches).toHaveLength(2);
  });
});

describe('Unsupported delivery services at checkout', () => {
  async function readyCart() {
    await prisma.branchSchedule.create({
      data: {
        branchId: fixture.branchB,
        dayOfWeek: cairoDayOfWeek(),
        opensAtMinutes: 0,
        closesAtMinutes: 1439,
      },
    });
    await cart.addItem(fixture.customerId, {
      branchId: fixture.branchB,
      productId: fixture.productId,
      quantity: 1,
    });
  }

  it('rejects SUPER_EXPRESS checkout', async () => {
    await readyCart();

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, {
        addressId: fixture.addressId,
        service: 'SUPER_EXPRESS',
        recipientName: 'Recipient',
        recipientPhone: '+201000000000',
      }),
    ).rejects.toThrow(
      'Super express delivery is not available for online orders yet',
    );
  });

  it('rejects SCHEDULED checkout even when a scheduled rate exists', async () => {
    await createZoneRate(prisma, fixture.branchB, fixture.zoneId, {
      service: 'SCHEDULED',
      fee: '20.00',
      minMinutes: 60,
      maxMinutes: 120,
    });
    await readyCart();

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, {
        addressId: fixture.addressId,
        service: 'SCHEDULED',
        recipientName: 'Recipient',
        recipientPhone: '+201000000000',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await prisma.order.count()).toBe(0);
  });
});
