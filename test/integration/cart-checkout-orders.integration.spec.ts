import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { CartService } from '../../src/cart/cart.service.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { OrdersService } from '../../src/orders/orders.service.js';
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
  createCartWithItem,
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
const cart = new CartService(client);
const notifications = new NotificationsService(client);
const checkout = new CheckoutService(client, notifications, new Clock());
const orders = new OrdersService(client, notifications);

type Fixture = {
  branchId: number;
  productId: number;
  customerId: number;
  employeeId: number;
  zoneId: number;
  addressId: number;
  batchId: number;
};

let fixture: Fixture;

async function buildFixture() {
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '20.00' });

  const customer = await createUser(prisma, customerRole.id);
  const employee = await createUser(prisma, employeeRole.id);
  await assignBranch(prisma, employee.id, branch.id);

  const zone = await createZone(prisma);
  const address = await createAddress(prisma, customer.id, zone.id);
  await createZoneRate(prisma, branch.id, zone.id, { service: 'STANDARD', fee: '15.00' });
  await createZoneRate(prisma, branch.id, zone.id, { service: 'EXPRESS', fee: '25.00' });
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

  fixture = {
    branchId: branch.id,
    productId: product.id,
    customerId: customer.id,
    employeeId: employee.id,
    zoneId: zone.id,
    addressId: address.id,
    batchId: batch.id,
  };
}

function checkoutDto(overrides: Record<string, unknown> = {}) {
  return {
    addressId: fixture.addressId,
    service: 'STANDARD',
    recipientName: 'Recipient',
    recipientPhone: '+201000000000',
    ...overrides,
  };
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

describe('CartService', () => {
  it('creates a cart on first add and accumulates repeat adds', async () => {
    await cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: fixture.productId, quantity: 2 });
    const item = await cart.addItem(fixture.customerId, {
      branchId: fixture.branchId,
      productId: fixture.productId,
      quantity: 3,
    });

    expect(item.quantity).toBe(5);
    expect(await prisma.cart.count({ where: { userId: fixture.customerId } })).toBe(1);
    expect(await prisma.cartItem.count()).toBe(1);
  });

  it('rejects a quantity above the unreserved available stock', async () => {
    await prisma.inventory.updateMany({ where: { branchId: fixture.branchId }, data: { reservedQuantity: 48 } });

    await expect(
      cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: fixture.productId, quantity: 3 }),
    ).rejects.toThrow('Only 2 units are available');
  });

  it('rejects a product that is unavailable in the branch', async () => {
    const other = await createProduct(prisma);
    await createBranchProduct(prisma, fixture.branchId, other.id, { isAvailable: false });

    await expect(
      cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: other.id, quantity: 1 }),
    ).rejects.toThrow('This product is not available in this branch');
  });

  it('rejects a branch that does not offer delivery', async () => {
    const branch = await createBranch(prisma, { deliveryEnabled: false });
    const product = await createProduct(prisma);
    await createBranchProduct(prisma, branch.id, product.id);

    await expect(
      cart.addItem(fixture.customerId, { branchId: branch.id, productId: product.id, quantity: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses to mix products from two branches in one cart', async () => {
    const otherBranch = await createBranch(prisma);
    const otherProduct = await createProduct(prisma);
    await createBranchProduct(prisma, otherBranch.id, otherProduct.id);
    await cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: fixture.productId, quantity: 1 });

    await expect(
      cart.addItem(fixture.customerId, { branchId: otherBranch.id, productId: otherProduct.id, quantity: 1 }),
    ).rejects.toThrow('Your cart contains items from another branch');
  });

  it('switches the cart branch when the cart is empty', async () => {
    const otherBranch = await createBranch(prisma);
    const otherProduct = await createProduct(prisma);
    await createBranchProduct(prisma, otherBranch.id, otherProduct.id);
    const otherBatch = await createBatch(prisma, otherProduct.id, { expiryDate: daysFromNow(200) });
    await createInventory(prisma, otherBranch.id, otherBatch.id, 5);
    await prisma.cart.create({ data: { userId: fixture.customerId, branchId: fixture.branchId } });

    await cart.addItem(fixture.customerId, { branchId: otherBranch.id, productId: otherProduct.id, quantity: 1 });

    const stored = await prisma.cart.findUniqueOrThrow({ where: { userId: fixture.customerId } });
    expect(stored.branchId).toBe(otherBranch.id);
  });

  it('does not let a customer update or remove another customer item', async () => {
    const other = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );
    const otherCart = await createCartWithItem(prisma, other.id, fixture.branchId, fixture.productId, 1);
    const item = await prisma.cartItem.findFirstOrThrow({ where: { cartId: otherCart.id } });

    await expect(
      cart.updateItem(fixture.customerId, item.id, { quantity: 2 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(cart.removeItem(fixture.customerId, item.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await prisma.cartItem.count({ where: { id: item.id } })).toBe(1);
  });

  it('updates a quantity within stock and rejects one above stock', async () => {
    await cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: fixture.productId, quantity: 1 });
    const item = await prisma.cartItem.findFirstOrThrow({ where: { cart: { userId: fixture.customerId } } });

    const updated = await cart.updateItem(fixture.customerId, item.id, { quantity: 10 });
    expect(updated.quantity).toBe(10);

    await expect(
      cart.updateItem(fixture.customerId, item.id, { quantity: 51 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('removes an item and clears the whole cart', async () => {
    await cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: fixture.productId, quantity: 1 });
    const item = await prisma.cartItem.findFirstOrThrow({ where: { cart: { userId: fixture.customerId } } });

    await cart.removeItem(fixture.customerId, item.id);
    expect(await prisma.cartItem.count()).toBe(0);

    await cart.addItem(fixture.customerId, { branchId: fixture.branchId, productId: fixture.productId, quantity: 1 });
    await cart.clearCart(fixture.customerId);
    expect(await prisma.cartItem.count()).toBe(0);
  });

  it('returns null when the customer has no cart yet', async () => {
    expect(await cart.findMyCart(fixture.customerId)).toBeNull();
  });
});

describe('CheckoutService.checkout', () => {
  beforeEach(async () => {
    await cart.addItem(fixture.customerId, {
      branchId: fixture.branchId,
      productId: fixture.productId,
      quantity: 3,
    });
  });

  it('creates a PENDING order, reserves stock and clears the cart', async () => {
    const order = await checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto());

    expect(order!.status).toBe('PENDING');
    expect(Number(order!.subtotal)).toBe(60);
    expect(Number(order!.deliveryFee)).toBe(15);
    expect(Number(order!.totalAmount)).toBe(75);
    expect(order!.items).toHaveLength(1);
    expect(order!.items[0].allocations).toHaveLength(1);
    expect(order!.items[0].allocations[0].status).toBe('RESERVED');
    expect(order!.events).toHaveLength(1);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(50);
    expect(stock.reservedQuantity).toBe(3);
    expect(await prisma.cartItem.count()).toBe(0);
  });

  it('replays the same Idempotency-Key without creating a second order', async () => {
    const key = `key-${uniqueSuffix()}`;
    const first = await checkout.checkout(fixture.customerId, key, checkoutDto());
    const second = await checkout.checkout(fixture.customerId, key, checkoutDto());

    expect(second!.id).toBe(first!.id);
    expect(await prisma.order.count()).toBe(1);
    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.reservedQuantity).toBe(3);
  });

  it('rejects the same key with different checkout data', async () => {
    const key = `key-${uniqueSuffix()}`;
    await checkout.checkout(fixture.customerId, key, checkoutDto());

    await expect(
      checkout.checkout(fixture.customerId, key, checkoutDto({ recipientName: 'Someone Else' })),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('allows the same key for a different customer', async () => {
    const key = `key-${uniqueSuffix()}`;
    await checkout.checkout(fixture.customerId, key, checkoutDto());

    const otherCustomer = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );
    const otherAddress = await createAddress(prisma, otherCustomer.id, fixture.zoneId);
    await prisma.cart.create({
      data: {
        userId: otherCustomer.id,
        branchId: fixture.branchId,
        items: { create: { productId: fixture.productId, quantity: 1 } },
      },
    });

    const order = await checkout.checkout(
      otherCustomer.id,
      key,
      checkoutDto({ addressId: otherAddress.id }),
    );

    expect(order!.userId).toBe(otherCustomer.id);
    expect(await prisma.order.count()).toBe(2);
  });

  it('rejects a missing or oversized Idempotency-Key', async () => {
    await expect(checkout.checkout(fixture.customerId, '  ', checkoutDto())).rejects.toThrow(
      'Idempotency-Key header is required',
    );
    await expect(
      checkout.checkout(fixture.customerId, 'k'.repeat(256), checkoutDto()),
    ).rejects.toThrow('Idempotency-Key is too long');
  });

  it('rejects an unsupported delivery service', async () => {
    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto({ service: 'SCHEDULED' })),
    ).rejects.toThrow('Scheduled delivery is not available for online orders yet');
  });

  it('rejects an empty cart', async () => {
    await cart.clearCart(fixture.customerId);

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toThrow('Your cart is empty');
  });

  it('rejects an address owned by another customer', async () => {
    const other = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );
    const foreignAddress = await createAddress(prisma, other.id, fixture.zoneId);

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto({ addressId: foreignAddress.id })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects an inactive delivery zone', async () => {
    await prisma.deliveryZone.update({ where: { id: fixture.zoneId }, data: { isActive: false } });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a branch without a rate for the requested service', async () => {
    await prisma.branchZoneRate.deleteMany({
      where: { branchId: fixture.branchId, zoneId: fixture.zoneId, service: 'STANDARD' },
    });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toThrow('This branch does not provide the selected delivery service');
  });

  it('rejects a rate without configured delivery minutes', async () => {
    await prisma.branchZoneRate.updateMany({
      where: { branchId: fixture.branchId, zoneId: fixture.zoneId, service: 'STANDARD' },
      data: { maxMinutes: null },
    });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toThrow('Delivery time is not configured for this service');
  });

  it('rejects checkout while the branch is closed', async () => {
    await prisma.branchSchedule.updateMany({
      where: { branchId: fixture.branchId },
      data: { isClosed: true },
    });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toThrow('Branch is currently closed');
  });

  it('rejects EXPRESS checkout when no delivery agent is available', async () => {
    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto({ service: 'EXPRESS' })),
    ).rejects.toThrow('No delivery driver is currently available for EXPRESS service');
  });

  it('accepts EXPRESS checkout when an on-duty delivery agent exists', async () => {
    const driverRole = await createRole(prisma, 'DRIVER');
    const driver = await createUser(prisma, driverRole.id);
    const jobTitle = await createJobTitle(prisma, 'DELIVERY_AGENT');
    await assignJobTitle(prisma, driver.id, jobTitle.id);
    await assignBranch(prisma, driver.id, fixture.branchId);

    const order = await checkout.checkout(
      fixture.customerId,
      `key-${uniqueSuffix()}`,
      checkoutDto({ service: 'EXPRESS' }),
    );

    expect(order!.service).toBe('EXPRESS');
    expect(Number(order!.deliveryFee)).toBe(25);
    expect(order!.estimatedMinMinutes).toBe(20);
  });

  it('rejects a product that requires a prescription', async () => {
    await prisma.product.update({ where: { id: fixture.productId }, data: { requiresPrescription: true } });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toThrow(
      'Prescription-only products cannot be ordered online yet. Remove them from the cart to continue.',
    );
  });

  it('rejects checkout when the remaining stock is reserved by another order', async () => {
    await prisma.inventory.updateMany({ where: { branchId: fixture.branchId }, data: { reservedQuantity: 49 } });

    await expect(
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ).rejects.toThrow('Insufficient online stock');
  });

  it('skips batches that expire inside the minimum shelf life window', async () => {
    const shortLived = await createBatch(prisma, fixture.productId, { expiryDate: daysFromNow(5) });
    await createInventory(prisma, fixture.branchId, shortLived.id, 20);
    await prisma.inventory.updateMany({ where: { batchId: fixture.batchId }, data: { quantity: 3 } });

    const order = await checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto());

    const allocation = order!.items[0].allocations[0];
    expect(allocation.inventory.batchId).toBe(fixture.batchId);
    expect(allocation.inventory.batchId).not.toBe(shortLived.id);
  });

  it('never reserves more than the available stock under concurrent checkouts', async () => {
    const secondCustomer = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );
    const secondAddress = await createAddress(
      prisma,
      secondCustomer.id,
      fixture.zoneId,
    );
    await prisma.cart.create({
      data: {
        userId: secondCustomer.id,
        branchId: fixture.branchId,
        items: { create: { productId: fixture.productId, quantity: 49 } },
      },
    });

    const results = await Promise.allSettled([
      checkout.checkout(secondCustomer.id, `key-${uniqueSuffix()}`, checkoutDto({ addressId: secondAddress.id })),
      checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto()),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    expect(fulfilled.length).toBe(1);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.reservedQuantity).toBeLessThanOrEqual(stock.quantity);
  });
});

describe('OrdersService lifecycle', () => {
  async function placedOrder() {
    await cart.addItem(fixture.customerId, {
      branchId: fixture.branchId,
      productId: fixture.productId,
      quantity: 2,
    });
    return checkout.checkout(fixture.customerId, `key-${uniqueSuffix()}`, checkoutDto());
  }

  it('allows a customer to cancel their own PENDING order and releases its reservation', async () => {
    const order = await placedOrder();

    const cancelled = await orders.cancelMine(fixture.customerId, order!.id);

    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancellationReason).toBe('CUSTOMER_REQUEST');
    expect(cancelled.cancelledAt).not.toBeNull();

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(0);

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order!.id } },
    });
    expect(allocation.status).toBe('RELEASED');
    expect(allocation.releasedAt).not.toBeNull();

    const event = await prisma.orderEvent.findFirstOrThrow({
      where: { orderId: order!.id, toValue: 'CANCELLED' },
    });
    expect(event.actorId).toBe(fixture.customerId);
    expect(event.fromValue).toBe('PENDING');
    expect(event.reason).toBe('Cancelled by customer');

    expect(
      await prisma.notification.count({
        where: {
          userId: fixture.customerId,
          orderId: order!.id,
          type: 'ORDER_CANCELLED',
        },
      }),
    ).toBe(1);
  });

  it('cancels a PENDING order when its inventory reservation counter has drifted', async () => {
    const order = await placedOrder();
    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });

    await prisma.inventory.update({
      where: { id: inventory.id },
      data: { reservedQuantity: 40 },
    });

    const cancelled = await orders.cancelMine(fixture.customerId, order!.id);

    expect(cancelled.status).toBe('CANCELLED');
    const updatedInventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: inventory.id },
    });
    expect(updatedInventory.reservedQuantity).toBe(0);

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order!.id } },
    });
    expect(allocation.status).toBe('RELEASED');
  });

  it('preserves other orders reservations when reconciling a drifted inventory counter', async () => {
    const firstOrder = await placedOrder();
    const secondOrder = await placedOrder();
    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });

    await prisma.inventory.update({
      where: { id: inventory.id },
      data: { reservedQuantity: 40 },
    });

    await orders.cancelMine(fixture.customerId, firstOrder!.id);

    const updatedInventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: inventory.id },
    });
    expect(updatedInventory.reservedQuantity).toBe(2);

    const remainingAllocation =
      await prisma.orderItemAllocation.findFirstOrThrow({
        where: {
          orderItem: { orderId: secondOrder!.id },
          status: 'RESERVED',
        },
      });
    expect(remainingAllocation.quantity).toBe(2);
  });

  it('keeps inventory reservations consistent when checkout races with cancellation', async () => {
    const order = await placedOrder();
    const secondCustomer = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );
    const secondAddress = await createAddress(prisma, secondCustomer.id, fixture.zoneId);
    await prisma.cart.create({
      data: {
        userId: secondCustomer.id,
        branchId: fixture.branchId,
        items: { create: { productId: fixture.productId, quantity: 2 } },
      },
    });

    const results = await Promise.allSettled([
      orders.cancelMine(fixture.customerId, order!.id),
      checkout.checkout(
        secondCustomer.id,
        `key-${uniqueSuffix()}`,
        checkoutDto({ addressId: secondAddress.id }),
      ),
    ]);

    expect(
      results.every((result) => result.status === 'fulfilled'),
    ).toBe(true);

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    const activeReservations = await prisma.orderItemAllocation.aggregate({
      where: {
        inventoryId: inventory.id,
        status: 'RESERVED',
      },
      _sum: { quantity: true },
    });
    expect(inventory.reservedQuantity).toBe(
      activeReservations._sum.quantity ?? 0,
    );
    expect(inventory.reservedQuantity).toBe(2);
  });

  it('does not allow a customer to cancel another customer order', async () => {
    const order = await placedOrder();
    const anotherCustomer = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } })).id,
    );

    await expect(
      orders.cancelMine(anotherCustomer.id, order!.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(inventory.reservedQuantity).toBe(2);
  });

  it('does not allow a customer to cancel after preparation starts', async () => {
    const order = await placedOrder();
    await orders.startPreparation(fixture.employeeId, order!.id);

    await expect(
      orders.cancelMine(fixture.customerId, order!.id),
    ).rejects.toBeInstanceOf(ConflictException);

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(inventory.reservedQuantity).toBe(2);
  });

  it('allows staff to cancel a PREPARING order with a reason and releases stock', async () => {
    const order = await placedOrder();
    await orders.startPreparation(fixture.employeeId, order!.id);

    const cancelled = await orders.cancelByStaff(
      fixture.employeeId,
      order!.id,
      'صنف تالف وغير صالح للصرف',
    );

    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancellationReason).toBe('OTHER');

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(0);

    const event = await prisma.orderEvent.findFirstOrThrow({
      where: { orderId: order!.id, toValue: 'CANCELLED' },
    });
    expect(event.actorId).toBe(fixture.employeeId);
    expect(event.fromValue).toBe('PREPARING');
    expect(event.reason).toBe('صنف تالف وغير صالح للصرف');
  });

  it('allows staff to cancel a READY_FOR_DELIVERY order before driver assignment', async () => {
    const order = await placedOrder();
    await orders.startPreparation(fixture.employeeId, order!.id);
    await orders.markReady(fixture.employeeId, order!.id);

    const cancelled = await orders.cancelByStaff(
      fixture.employeeId,
      order!.id,
      'تم اكتشاف تلف في أحد الأصناف قبل التسليم للمندوب',
    );

    expect(cancelled.status).toBe('CANCELLED');
    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order!.id },
    });
    expect(delivery.status).toBe('CANCELLED');
    expect(delivery.tripId).toBeNull();

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(0);
  });

  it('requires a meaningful reason for staff cancellation', async () => {
    const order = await placedOrder();

    await expect(
      orders.cancelByStaff(fixture.employeeId, order!.id, '  '),
    ).rejects.toBeInstanceOf(BadRequestException);

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: order!.id },
    });
    expect(stored.status).toBe('PENDING');
  });

  it('releases a reservation only once when customer cancellations race', async () => {
    const order = await placedOrder();

    const results = await Promise.allSettled([
      orders.cancelMine(fixture.customerId, order!.id),
      orders.cancelMine(fixture.customerId, order!.id),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(0);
    expect(
      await prisma.orderItemAllocation.count({
        where: {
          orderItem: { orderId: order!.id },
          status: 'RELEASED',
        },
      }),
    ).toBe(1);
  });

  it('moves an order from PENDING to PREPARING and records the event', async () => {
    const order = await placedOrder();

    const updated = await orders.startPreparation(fixture.employeeId, order!.id);

    expect(updated.status).toBe('PREPARING');
    expect(updated.preparingAt).not.toBeNull();
    expect(updated.preparedById).toBe(fixture.employeeId);
    const event = await prisma.orderEvent.findFirstOrThrow({
      where: { orderId: order!.id, toValue: 'PREPARING' },
    });
    expect(event.actorId).toBe(fixture.employeeId);
    expect(event.fromValue).toBe('PENDING');
  });

  it('refuses to start preparation twice', async () => {
    const order = await placedOrder();
    await orders.startPreparation(fixture.employeeId, order!.id);

    await expect(
      orders.startPreparation(fixture.employeeId, order!.id),
    ).rejects.toThrow('Only PENDING orders can start preparation');
  });

  it('creates the delivery record when the order is marked ready', async () => {
    const order = await placedOrder();
    await orders.startPreparation(fixture.employeeId, order!.id);

    const updated = await orders.markReady(fixture.employeeId, order!.id);

    expect(updated.status).toBe('READY_FOR_DELIVERY');
    const delivery = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order!.id } });
    expect(delivery.status).toBe('WAITING_DRIVER');
  });

  it('refuses to mark ready an order that is not preparing', async () => {
    const order = await placedOrder();

    await expect(
      orders.markReady(fixture.employeeId, order!.id),
    ).rejects.toThrow('Only PREPARING orders can be marked as ready');
  });

  it('hides orders from staff of another branch', async () => {
    const order = await placedOrder();
    const otherBranch = await createBranch(prisma);
    const outsider = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'EMPLOYEE' } })).id,
    );
    await assignBranch(prisma, outsider.id, otherBranch.id);

    await expect(orders.findOne(outsider.id, order!.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      orders.startPreparation(outsider.id, order!.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a customer from listing orders', async () => {
    await expect(
      orders.findAll(fixture.customerId, { page: 1, limit: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('paginates orders for the branch staff', async () => {
    await placedOrder();

    const result = await orders.findAll(fixture.employeeId, { page: 1, limit: 10 });

    expect(result.data).toHaveLength(1);
    expect(result.meta).toEqual({ total: 1, page: 1, limit: 10, totalPages: 1 });
    expect(result.data[0]._count.items).toBe(1);
  });
});
