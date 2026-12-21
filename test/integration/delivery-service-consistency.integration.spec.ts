import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Clock } from '../../src/common/clock.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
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
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const checkout = new CheckoutService(client, new NotificationsService(client), new Clock());

const SCHEDULED_MESSAGE = 'Scheduled delivery is not available for online orders yet';
const SUPER_EXPRESS_MESSAGE =
  'Super express delivery is not available for online orders yet';
const DRIVER_MESSAGE = 'No delivery driver is currently available for EXPRESS service';

type Fixture = {
  branchId: number;
  productId: number;
  customerId: number;
  addressId: number;
  driverId: number;
};

let fixture: Fixture;

async function buildFixture() {
  const customerRole = await createRole(prisma, 'CUSTOMER');
  const driverRole = await createRole(prisma, 'DRIVER');
  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '20.00' });

  const zone = await createZone(prisma);
  const customer = await createUser(prisma, customerRole.id);
  const address = await createAddress(prisma, customer.id, zone.id);

  const services = ['STANDARD', 'EXPRESS', 'SUPER_EXPRESS', 'SCHEDULED'] as const;

  for (const service of services) {
    await createZoneRate(prisma, branch.id, zone.id, {
      service,
      fee: '15.00',
      minMinutes: 30,
      maxMinutes: 45,
    });
  }

  await prisma.branchSchedule.create({
    data: {
      branchId: branch.id,
      dayOfWeek: cairoDayOfWeek(),
      opensAtMinutes: 0,
      closesAtMinutes: 1439,
      isClosed: false,
    },
  });

  const batch = await createBatch(prisma, product.id, { expiryDate: daysFromNow(400) });
  await createInventory(prisma, branch.id, batch.id, 50);

  const jobTitle = await createJobTitle(prisma, 'DELIVERY_AGENT');
  const driver = await createUser(prisma, driverRole.id);
  await assignBranch(prisma, driver.id, branch.id);
  await assignJobTitle(prisma, driver.id, jobTitle.id);

  fixture = {
    branchId: branch.id,
    productId: product.id,
    customerId: customer.id,
    addressId: address.id,
    driverId: driver.id,
  };
}

function dto(service: 'STANDARD' | 'EXPRESS' | 'SUPER_EXPRESS' | 'SCHEDULED') {
  return {
    addressId: fixture.addressId,
    service,
    recipientName: 'Recipient',
    recipientPhone: '+201000000000',
  };
}

async function putInCart() {
  await prisma.cart.create({
    data: {
      userId: fixture.customerId,
      branchId: fixture.branchId,
      items: { create: [{ productId: fixture.productId, quantity: 1 }] },
    },
  });
}

async function setDriverOnDuty(onDuty: boolean) {
  await prisma.userBranch.updateMany({
    where: { userId: fixture.driverId },
    data: { isOnDuty: onDuty },
  });
}

let keyCounter = 0;

function nextKey() {
  keyCounter += 1;

  return `delivery-service-key-${keyCounter}`;
}

const FIXED_NOW = new Date('2026-06-17T09:00:00.000Z');

beforeEach(async () => {
  vi.useFakeTimers({ now: FIXED_NOW, shouldAdvanceTime: true, toFake: ['Date'] });
  await truncateAll(prisma);
  await buildFixture();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('delivery service consistency', () => {
  it('refuses a scheduled order instead of creating an unscheduled one', async () => {
    await putInCart();

    await expect(
      checkout.checkout(fixture.customerId, nextKey(), dto('SCHEDULED')),
    ).rejects.toThrow(SCHEDULED_MESSAGE);

    expect(await prisma.order.count()).toBe(0);
  });

  it('refuses a super express order with its own message', async () => {
    await setDriverOnDuty(true);
    await putInCart();

    await expect(
      checkout.checkout(fixture.customerId, nextKey(), dto('SUPER_EXPRESS')),
    ).rejects.toThrow(SUPER_EXPRESS_MESSAGE);

    expect(await prisma.order.count()).toBe(0);
  });

  it('accepts an express order when a driver is on duty', async () => {
    await setDriverOnDuty(true);
    await putInCart();

    const order = await checkout.checkout(
      fixture.customerId,
      nextKey(),
      dto('EXPRESS'),
    );

    expect(order?.service).toBe('EXPRESS');
  });

  it('still refuses an express order when no driver is on duty', async () => {
    await setDriverOnDuty(false);
    await putInCart();

    await expect(
      checkout.checkout(fixture.customerId, nextKey(), dto('EXPRESS')),
    ).rejects.toThrow(DRIVER_MESSAGE);
  });

  it('accepts a standard order without any driver', async () => {
    await setDriverOnDuty(false);
    await putInCart();

    const order = await checkout.checkout(
      fixture.customerId,
      nextKey(),
      dto('STANDARD'),
    );

    expect(order?.service).toBe('STANDARD');
  });
});
