import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const cart = new CartService(client);
const checkout = new CheckoutService(client, new NotificationsService(client), new Clock());

const PRESCRIPTION_MESSAGE =
  'This product requires a prescription and cannot be ordered online yet';
const CHECKOUT_MESSAGE =
  'Prescription-only products cannot be ordered online yet. Remove them from the cart to continue.';

type Fixture = {
  branchId: number;
  customerId: number;
  addressId: number;
  regularProductId: number;
  prescriptionProductId: number;
};

let fixture: Fixture;

async function buildFixture() {
  const customerRole = await createRole(prisma, 'CUSTOMER');
  const branch = await createBranch(prisma);
  const regular = await createProduct(prisma);
  const prescription = await createProduct(prisma, { requiresPrescription: true });

  await createBranchProduct(prisma, branch.id, regular.id, { sellingPrice: '20.00' });
  await createBranchProduct(prisma, branch.id, prescription.id, { sellingPrice: '30.00' });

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

  for (const product of [regular, prescription]) {
    const batch = await createBatch(prisma, product.id, { expiryDate: daysFromNow(400) });
    await createInventory(prisma, branch.id, batch.id, 50);
  }

  fixture = {
    branchId: branch.id,
    customerId: customer.id,
    addressId: address.id,
    regularProductId: regular.id,
    prescriptionProductId: prescription.id,
  };
}

function checkoutDto() {
  return {
    addressId: fixture.addressId,
    service: 'STANDARD' as const,
    recipientName: 'Recipient',
    recipientPhone: '+201000000000',
  };
}

async function putInCart(productIds: number[]) {
  await prisma.cart.create({
    data: {
      userId: fixture.customerId,
      branchId: fixture.branchId,
      items: {
        create: productIds.map((productId) => ({ productId, quantity: 1 })),
      },
    },
  });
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

describe('prescription-only products', () => {
  it('refuses to add one to the cart and says why', async () => {
    await expect(
      cart.addItem(fixture.customerId, {
        branchId: fixture.branchId,
        productId: fixture.prescriptionProductId,
        quantity: 1,
      }),
    ).rejects.toThrow(PRESCRIPTION_MESSAGE);

    expect(await prisma.cartItem.count()).toBe(0);
  });

  it('still adds a regular product', async () => {
    const item = await cart.addItem(fixture.customerId, {
      branchId: fixture.branchId,
      productId: fixture.regularProductId,
      quantity: 1,
    });

    expect(item?.quantity).toBe(1);
  });

  it('refuses checkout when the cart holds a prescription-only product', async () => {
    await putInCart([fixture.prescriptionProductId]);

    await expect(
      checkout.checkout(fixture.customerId, 'key-prescription-only', checkoutDto()),
    ).rejects.toThrow(CHECKOUT_MESSAGE);

    expect(await prisma.order.count()).toBe(0);
  });

  it('names the prescription rule when the cart mixes both kinds', async () => {
    await putInCart([fixture.regularProductId, fixture.prescriptionProductId]);

    await expect(
      checkout.checkout(fixture.customerId, 'key-mixed-cart', checkoutDto()),
    ).rejects.toThrow(CHECKOUT_MESSAGE);
  });

  it('places the order when every product can be sold online', async () => {
    await putInCart([fixture.regularProductId]);

    const order = await checkout.checkout(
      fixture.customerId,
      'key-regular-only',
      checkoutDto(),
    );

    expect(order).not.toBeNull();
    expect(order?.id).toBeGreaterThan(0);
    expect(await prisma.order.count()).toBe(1);
  });

  it('rejects the cart add before any stock is touched', async () => {
    const before = await prisma.inventory.aggregate({
      where: { branchId: fixture.branchId },
      _sum: { quantity: true, reservedQuantity: true },
    });

    await expect(
      cart.addItem(fixture.customerId, {
        branchId: fixture.branchId,
        productId: fixture.prescriptionProductId,
        quantity: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const after = await prisma.inventory.aggregate({
      where: { branchId: fixture.branchId },
      _sum: { quantity: true, reservedQuantity: true },
    });

    expect(after._sum.quantity).toBe(before._sum.quantity);
    expect(after._sum.reservedQuantity).toBe(before._sum.reservedQuantity);
  });
});
