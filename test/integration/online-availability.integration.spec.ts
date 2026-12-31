import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';

import { CartService } from '../../src/cart/cart.service.js';
import { Clock } from '../../src/common/clock.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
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

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const cart = new CartService(client);
const fixedClock = {
  now: () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return new Date(
      Date.UTC(
        Number(values.year),
        Number(values.month) - 1,
        Number(values.day),
        8,
        0,
        0,
      ),
    );
  },
} as Clock;
const checkout = new CheckoutService(
  client,
  new NotificationsService(client),
  fixedClock,
);

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
});

type Fixture = {
  branchId: number;
  productId: number;
  customerId: number;
  addressId: number;
};

async function buildFixture(): Promise<Fixture> {
  const customerRole = await createRole(prisma, 'CUSTOMER');
  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '20.00' });
  const customer = await createUser(prisma, customerRole.id);
  const zone = await createZone(prisma);
  const address = await createAddress(prisma, customer.id, zone.id);
  await createZoneRate(prisma, branch.id, zone.id, { service: 'STANDARD', fee: '15.00' });
  await prisma.branchSchedule.create({
    data: {
      branchId: branch.id,
      dayOfWeek: cairoDayOfWeek(),
      opensAtMinutes: 0,
      closesAtMinutes: 1439,
      isClosed: false,
    },
  });

  return {
    branchId: branch.id,
    productId: product.id,
    customerId: customer.id,
    addressId: address.id,
  };
}

describe('online availability window', () => {
  it('refuses a batch inside the minimum shelf-life window in the cart', async () => {
    const fixture = await buildFixture();
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(20),
    });
    await createInventory(prisma, fixture.branchId, batch.id, 10);

    await expect(
      cart.addItem(fixture.customerId, {
        branchId: fixture.branchId,
        productId: fixture.productId,
        quantity: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      cart.addItem(fixture.customerId, {
        branchId: fixture.branchId,
        productId: fixture.productId,
        quantity: 1,
      }),
    ).rejects.toThrow('Only 0 units are available');
  });

  it('refuses the same batch at checkout, so both surfaces agree', async () => {
    const fixture = await buildFixture();
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(20),
    });
    await createInventory(prisma, fixture.branchId, batch.id, 10);
    await prisma.cart.create({
      data: {
        userId: fixture.customerId,
        branchId: fixture.branchId,
        items: {
          create: { productId: fixture.productId, quantity: 1 },
        },
      },
    });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, {
        addressId: fixture.addressId,
        service: 'STANDARD',
        recipientName: 'Test',
        recipientPhone: '+201000000000',
      }),
    ).rejects.toThrow('Insufficient online stock');
  });

  it('still sells stock that clears the window, and reserves it once', async () => {
    const fixture = await buildFixture();
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(120),
    });
    await createInventory(prisma, fixture.branchId, batch.id, 10);

    const added = await cart.addItem(fixture.customerId, {
      branchId: fixture.branchId,
      productId: fixture.productId,
      quantity: 4,
    });

    expect(added.quantity).toBe(4);

    const order = await checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, {
      addressId: fixture.addressId,
      service: 'STANDARD',
      recipientName: 'Test',
      recipientPhone: '+201000000000',
    });

    expect(order?.items[0].allocations).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: fixture.branchId, batchId: batch.id },
      },
    });

    expect(inventory.quantity).toBe(10);
    expect(inventory.reservedQuantity).toBe(4);
  });
});
