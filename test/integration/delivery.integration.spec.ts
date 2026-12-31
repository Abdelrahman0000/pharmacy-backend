import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';

import { DeliveryService } from '../../src/delivery/delivery.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { CartService } from '../../src/cart/cart.service.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { OrdersService } from '../../src/orders/orders.service.js';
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
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;

const emailStub = {
  sendDeliveryOtpEmail: vi.fn().mockResolvedValue(undefined),
  sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
} as unknown as EmailService;

const config = new ConfigService({
  DELIVERY_OTP_SECRET: process.env.DELIVERY_OTP_SECRET,
});

const cart = new CartService(client);
const notifications = new NotificationsService(client);
const checkout = new CheckoutService(client, notifications, new Clock());
const orders = new OrdersService(client, notifications);
const delivery = new DeliveryService(
  client,
  new InventoryService(client),
  emailStub,
  config,
  notifications,
);

const FIXED_NOW = new Date('2026-06-17T09:00:00.000Z');

type Fixture = {
  branchId: number;
  productId: number;
  batchId: number;
  customerId: number;
  addressId: number;
  zoneId: number;
  managerId: number;
  driverId: number;
  receiverId: number;
  ownerId: number;
  unassignedEmployeeId: number;
};

let fixture: Fixture;

async function buildFixture() {
  const managerRole = await createRole(prisma, 'BRANCH_MANAGER');
  const driverRole = await createRole(prisma, 'DRIVER');
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '30.00' });

  const zone = await createZone(prisma);
  const customer = await createUser(prisma, customerRole.id);
  const address = await createAddress(prisma, customer.id, zone.id);
  await createZoneRate(prisma, branch.id, zone.id, { service: 'STANDARD', fee: '10.00' });
  await prisma.branchSchedule.create({
    data: {
      branchId: branch.id,
      dayOfWeek: cairoDayOfWeek(),
      opensAtMinutes: 0,
      closesAtMinutes: 1439,
    },
  });

  const batch = await createBatch(prisma, product.id, { expiryDate: daysFromNow(400) });
  await createInventory(prisma, branch.id, batch.id, 20);

  const jobTitle = await createJobTitle(prisma, 'DELIVERY_AGENT');
  const manager = await createUser(prisma, managerRole.id);
  const driver = await createUser(prisma, driverRole.id);
  const receiver = await createUser(prisma, employeeRole.id);
  const owner = await createUser(prisma, ownerRole.id);
  const unassignedEmployee = await createUser(prisma, employeeRole.id);
  await assignBranch(prisma, manager.id, branch.id);
  await assignBranch(prisma, driver.id, branch.id);
  await assignBranch(prisma, receiver.id, branch.id);
  await assignJobTitle(prisma, driver.id, jobTitle.id);

  fixture = {
    branchId: branch.id,
    productId: product.id,
    batchId: batch.id,
    customerId: customer.id,
    addressId: address.id,
    zoneId: zone.id,
    managerId: manager.id,
    driverId: driver.id,
    receiverId: receiver.id,
    ownerId: owner.id,
    unassignedEmployeeId: unassignedEmployee.id,
  };
}

async function readyOrder(quantity = 2) {
  await cart.addItem(fixture.customerId, {
    branchId: fixture.branchId,
    productId: fixture.productId,
    quantity,
  });
  const order = await checkout.checkout(fixture.customerId, `key-${Date.now()}-${Math.random()}`, {
    addressId: fixture.addressId,
    service: 'STANDARD',
    recipientName: 'Recipient',
    recipientPhone: '+201000000000',
  });
  await orders.startPreparation(fixture.managerId, order!.id);
  await orders.markReady(fixture.managerId, order!.id);
  return order!;
}

async function runningTrip(quantity = 2) {
  const order = await readyOrder(quantity);
  const trip = await delivery.createTrip(fixture.managerId, {
    branchId: fixture.branchId,
    driverId: fixture.driverId,
    orderIds: [order.id],
  });
  const started = await delivery.startTrip(fixture.driverId, trip.id);
  const otpEmail = (emailStub.sendDeliveryOtpEmail as unknown as { mock: { calls: unknown[][] } })
    .mock.calls[0];
  return { order, trip: started, otp: otpEmail[1] as string };
}

beforeEach(async () => {
  vi.useFakeTimers({ now: FIXED_NOW, shouldAdvanceTime: true, toFake: ['Date'] });
  await truncateAll(prisma);
  await buildFixture();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('Delivery zones and rates', () => {
  it('rejects a duplicate governorate, city and zone name', async () => {
    const zone = await createZone(prisma);

    await expect(
      delivery.createZone({
        governorate: zone.governorate,
        city: zone.city,
        name: zone.name,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lists only active zones publicly but all zones for staff', async () => {
    const inactive = await createZone(prisma, false);

    const active = await delivery.findActiveZones();
    const all = await delivery.findAllZones({ page: 1, limit: 50 });

    expect(active.some((zone) => zone.id === inactive.id)).toBe(false);
    expect(all.some((zone) => zone.id === inactive.id)).toBe(true);
  });

  it('rejects a duplicate rate for the same branch, zone and service', async () => {
    await expect(
      delivery.createBranchZoneRate({
        branchId: fixture.branchId,
        zoneId: fixture.zoneId,
        service: 'STANDARD',
        fee: 12,
        minMinutes: 10,
        maxMinutes: 20,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('Driver availability', () => {
  it('returns eligible drivers with only the dispatcher fields', async () => {
    const drivers = await delivery.findEligibleDrivers(
      fixture.managerId,
      fixture.branchId,
    );

    expect(drivers).toEqual([
      {
        id: fixture.driverId,
        name: expect.any(String),
        phone: expect.any(String),
      },
    ]);
  });

  it('rejects a branch outside the manager scope', async () => {
    const otherBranch = await createBranch(prisma);

    await expect(
      delivery.findEligibleDrivers(fixture.managerId, otherBranch.id),
    ).rejects.toThrow('You are not allowed to access this branch');
  });

  it('does not return a driver who already has an active trip', async () => {
    const order = await readyOrder();
    await delivery.createTrip(fixture.managerId, {
      branchId: fixture.branchId,
      driverId: fixture.driverId,
      orderIds: [order.id],
    });

    expect(
      await delivery.findEligibleDrivers(fixture.managerId, fixture.branchId),
    ).toEqual([]);
  });

  it('counts only on-duty delivery agents without an active trip', async () => {
    expect(await delivery.countAvailableDrivers(fixture.branchId)).toBe(1);

    await prisma.userBranch.updateMany({
      where: { userId: fixture.driverId },
      data: { isOnDuty: false },
    });

    expect(await delivery.countAvailableDrivers(fixture.branchId)).toBe(0);
  });

  it('ignores users without the DELIVERY_AGENT job title', async () => {
    await prisma.userJobTitle.updateMany({
      where: { userId: fixture.driverId },
      data: { endedAt: new Date() },
    });

    expect(await delivery.countAvailableDrivers(fixture.branchId)).toBe(0);
  });
});

describe('Delivery trip lifecycle and OTP', () => {
  it('assigns the delivery to the trip and marks the order out for delivery', async () => {
    const { order, trip } = await runningTrip();

    expect(trip.status).toBe('IN_PROGRESS');
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.status).toBe('PICKED_UP');
    expect(stored.tripId).toBe(trip.id);
    expect(stored.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.otpAttempts).toBe(0);
    expect(stored.otpExpiresAt).toBeNull();

    const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(storedOrder.status).toBe('OUT_FOR_DELIVERY');
    expect(emailStub.sendDeliveryOtpEmail).toHaveBeenCalledTimes(1);
  });

  it('hashes the OTP with the order id and the configured secret', async () => {
    const { order, otp } = await runningTrip();

    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    const expected = createHmac('sha256', process.env.DELIVERY_OTP_SECRET!)
      .update(`${order.id}:${otp}`)
      .digest('hex');

    expect(stored.otpHash).toBe(expected);
    expect(otp).toMatch(/^\d{6}$/);
  });

  it('refuses to start a trip that is not assigned to the driver', async () => {
    const order = await readyOrder();
    const trip = await delivery.createTrip(fixture.managerId, {
      branchId: fixture.branchId,
      driverId: fixture.driverId,
      orderIds: [order.id],
    });

    await expect(
      delivery.startTrip(fixture.receiverId, trip.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a second start of the same trip', async () => {
    const { trip } = await runningTrip();

    await expect(
      delivery.startTrip(fixture.driverId, trip.id),
    ).rejects.toThrow('Only planned trips can be started');
  });

  it('creates the sale, consumes the reservation and decrements stock on a valid OTP', async () => {
    const { order, otp } = await runningTrip(2);

    const result = await delivery.confirmDelivery(fixture.driverId, order.id, { otp });

    expect(result.saleId).toBeTypeOf('number');
    const sale = await prisma.sales.findUniqueOrThrow({
      where: { id: result.saleId! },
      include: { items: true },
    });
    expect(sale.orderId).toBe(order.id);
    expect(sale.status).toBe('COMPLETED');
    expect(sale.items).toHaveLength(1);
    expect(sale.items[0].quantity).toBe(2);
    expect(sale.invoiceNumber).toBe(`DEL-${order.orderNumber}`);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(18);
    expect(stock.reservedQuantity).toBe(0);

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });
    expect(allocation.status).toBe('CONSUMED');
    expect(allocation.consumedAt).not.toBeNull();

    const storedDelivery = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(storedDelivery.status).toBe('DELIVERED');
    expect(storedDelivery.confirmationMethod).toBe('OTP');
    expect(storedDelivery.otpHash).toBeNull();
    expect(storedDelivery.otpVerifiedAt).not.toBeNull();

    const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(storedOrder.status).toBe('DELIVERED');
  });

  it('rejects a wrong OTP and counts the attempt without consuming stock', async () => {
    const { order } = await runningTrip(2);

    await expect(
      delivery.confirmDelivery(fixture.driverId, order.id, { otp: '000000' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.otpAttempts).toBe(1);
    expect(stored.otpHash).not.toBeNull();
    expect(await prisma.sales.count()).toBe(0);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(20);
    expect(stock.reservedQuantity).toBe(2);
  });

  it('locks the OTP after five wrong attempts and records an event', async () => {
    const { order } = await runningTrip(2);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        delivery.confirmDelivery(fixture.driverId, order.id, { otp: '111111' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }

    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.otpAttempts).toBe(5);
    expect(stored.otpHash).toBeNull();
    expect(
      await prisma.orderEvent.count({ where: { orderId: order.id, type: 'OTP_LOCKED' } }),
    ).toBe(1);

    await expect(
      delivery.confirmDelivery(fixture.driverId, order.id, { otp: '111111' }),
    ).rejects.toThrow('OTP is unavailable');
  });

  it('refuses to confirm a delivery that belongs to another driver', async () => {
    const { order } = await runningTrip(2);
    const otherDriver = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'DRIVER' } })).id,
    );
    const jobTitle = await prisma.jobTitle.findFirstOrThrow({ where: { name: 'DELIVERY_AGENT' } });
    await assignJobTitle(prisma, otherDriver.id, jobTitle.id);
    await assignBranch(prisma, otherDriver.id, fixture.branchId);

    await expect(
      delivery.confirmDelivery(otherDriver.id, order.id, { otp: '123456' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to confirm when the driver is no longer on duty', async () => {
    const { order, otp } = await runningTrip(2);
    await prisma.userBranch.updateMany({
      where: { userId: fixture.driverId },
      data: { isOnDuty: false },
    });

    await expect(
      delivery.confirmDelivery(fixture.driverId, order.id, { otp }),
    ).rejects.toThrow('You are not on duty at this branch');
  });
});

describe('Delivery OTP lifecycle', () => {
  function lastOtpEmail() {
    const calls = (emailStub.sendDeliveryOtpEmail as unknown as { mock: { calls: unknown[][] } })
      .mock.calls;
    return calls[calls.length - 1][1] as string;
  }

  function advanceSeconds(seconds: number) {
    vi.setSystemTime(new Date(FIXED_NOW.getTime() + seconds * 1000));
  }

  it('confirms a delivery with a valid OTP', async () => {
    const { order, otp } = await runningTrip(2);
    advanceSeconds(60);

    const confirmed = await delivery.confirmDelivery(fixture.driverId, order.id, { otp });

    expect(confirmed.message).toBe('Delivery confirmed successfully');
    expect(confirmed.invalidOtp).toBe(false);
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.status).toBe('DELIVERED');
    const sale = await prisma.sales.findUniqueOrThrow({ where: { id: confirmed.saleId } });
    expect(sale.userId).toBe(fixture.customerId);
  });

  it('keeps the OTP valid after a long period until it is used', async () => {
    const { order, otp } = await runningTrip(2);
    const issued = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    advanceSeconds(60 * 60 * 24 * 30);

    const beforeConfirm = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });

    expect(beforeConfirm.otpHash).toBe(issued.otpHash);
    expect(beforeConfirm.otpExpiresAt).toBeNull();
    expect(beforeConfirm.status).toBe('PICKED_UP');
    expect(beforeConfirm.otpAttempts).toBe(0);

    const confirmed = await delivery.confirmDelivery(fixture.driverId, order.id, { otp });

    expect(confirmed.message).toBe('Delivery confirmed successfully');
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.status).toBe('DELIVERED');
    expect(stored.otpVerifiedAt).not.toBeNull();
  });

  it('rejects a second confirmation after the OTP was used', async () => {
    const { order, otp } = await runningTrip(2);
    await delivery.confirmDelivery(fixture.driverId, order.id, { otp });

    await expect(
      delivery.confirmDelivery(fixture.driverId, order.id, { otp }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await prisma.sales.count()).toBe(1);
  });

  it('rejects the previous OTP after a resend', async () => {
    const { order, otp: originalOtp } = await runningTrip();
    await prisma.delivery.updateMany({
      where: { orderId: order.id },
      data: { otpSentAt: new Date(FIXED_NOW.getTime() - 120_000) },
    });

    await delivery.resendDeliveryOtp(fixture.driverId, order.id);
    const resentOtp = lastOtpEmail();

    expect(resentOtp).not.toBe(originalOtp);
    await expect(
      delivery.confirmDelivery(fixture.driverId, order.id, { otp: originalOtp }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const confirmed = await delivery.confirmDelivery(fixture.driverId, order.id, {
      otp: resentOtp,
    });
    expect(confirmed.message).toBe('Delivery confirmed successfully');
    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.status).toBe('DELIVERED');
  });

  it('issues a new OTP on resend without applying an expiry', async () => {
    const { order } = await runningTrip();
    const initial = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    await prisma.delivery.update({
      where: { id: initial.id },
      data: { otpSentAt: new Date(FIXED_NOW.getTime() - 120_000) },
    });

    await delivery.resendDeliveryOtp(fixture.driverId, order.id);

    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });

    expect(stored.otpHash).not.toBe(initial.otpHash);
    expect(stored.otpExpiresAt).toBeNull();
    expect(stored.otpAttempts).toBe(0);
  });

  it('keeps the resent OTP valid after a long period', async () => {
    const { order } = await runningTrip();
    await prisma.delivery.updateMany({
      where: { orderId: order.id },
      data: { otpSentAt: new Date(FIXED_NOW.getTime() - 120_000) },
    });

    await delivery.resendDeliveryOtp(fixture.driverId, order.id);
    const resentOtp = lastOtpEmail();
    advanceSeconds(60 * 60 * 24 * 30);

    const confirmed = await delivery.confirmDelivery(fixture.driverId, order.id, {
      otp: resentOtp,
    });

    expect(confirmed.message).toBe('Delivery confirmed successfully');
  });

  it('does not let a resend unlock a locked OTP', async () => {
    const { order } = await runningTrip();
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(
        delivery.confirmDelivery(fixture.driverId, order.id, { otp: '000000' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    await prisma.delivery.updateMany({
      where: { orderId: order.id },
      data: { otpSentAt: new Date(FIXED_NOW.getTime() - 120_000) },
    });

    await expect(
      delivery.resendDeliveryOtp(fixture.driverId, order.id),
    ).rejects.toThrow('OTP is unavailable');
    expect(await prisma.sales.count()).toBe(0);
  });

  it('does not accept an OTP once the trip is no longer in progress', async () => {
    const { order, trip, otp } = await runningTrip();
    await prisma.deliveryTrip.update({
      where: { id: trip.id },
      data: { status: 'COMPLETED' },
    });

    await expect(
      delivery.confirmDelivery(fixture.driverId, order.id, { otp }),
    ).rejects.toThrow('Trip is not in progress');
    expect(await prisma.sales.count()).toBe(0);
  });

  it('does not return the plaintext OTP from a resend', async () => {
    const { order } = await runningTrip();
    await prisma.delivery.updateMany({
      where: { orderId: order.id },
      data: { otpSentAt: new Date(FIXED_NOW.getTime() - 120_000) },
    });

    const result = await delivery.resendDeliveryOtp(fixture.driverId, order.id);
    const resentOtp = lastOtpEmail();

    expect(result).not.toHaveProperty('otp');
    expect(JSON.stringify(result)).not.toContain(resentOtp);
  });
});

describe('Cash collection', () => {
  it('collects the order total once for a delivered cash order', async () => {
    const { order, otp } = await runningTrip(2);
    await delivery.confirmDelivery(fixture.driverId, order.id, { otp });

    const result = await delivery.collectCash(fixture.driverId, order.id);

    expect(Number(result.amount)).toBe(70);
    const storedDelivery = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(Number(storedDelivery.cashCollectedAmount)).toBe(70);
    expect(storedDelivery.cashCollectedAt).not.toBeNull();

    const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(storedOrder.paymentStatus).toBe('COLLECTED');

    await expect(
      delivery.collectCash(fixture.driverId, order.id),
    ).rejects.toThrow('Payment has already been collected');
  });

  it('refuses cash collection before the order is delivered', async () => {
    const { order } = await runningTrip(2);

    await expect(
      delivery.collectCash(fixture.driverId, order.id),
    ).rejects.toThrow('Order has not been delivered');
  });
});

describe('Failed delivery and returns', () => {
  it('marks the delivery failed and the order returning', async () => {
    const { order } = await runningTrip(2);

    const result = await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });

    expect(result.delivery.status).toBe('FAILED');
    expect(result.order.status).toBe('RETURNING');
    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(20);
    expect(stock.reservedQuantity).toBe(2);
  });

  it('forbids the driver from receiving their own returned delivery', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    await delivery.returnTripToBranch(fixture.driverId, (await prisma.deliveryTrip.findFirstOrThrow()).id);

    await expect(
      delivery.receiveReturn(fixture.driverId, order.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows the company owner to receive a return without a branch assignment', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);

    await delivery.receiveReturn(fixture.ownerId, order.id);

    const stored = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(stored.status).toBe('RETURNED');
    expect(stored.returnReceivedById).toBe(fixture.ownerId);
  });

  it('allows the company owner to inspect a return without a branch assignment', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);
    await delivery.receiveReturn(fixture.ownerId, order.id);
    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });

    await delivery.inspectReturn(fixture.ownerId, order.id, {
      items: [{ allocationId: allocation.id, damagedQuantity: 0 }],
    });

    const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored.status).toBe('CANCELLED');
    const inspected = await prisma.orderItemAllocation.findUniqueOrThrow({
      where: { id: allocation.id },
    });
    expect(inspected.inspectedById).toBe(fixture.ownerId);
  });

  it('keeps branch assignment requirements for non-owner return receivers', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);

    await expect(
      delivery.receiveReturn(fixture.unassignedEmployeeId, order.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('releases the reservation when the return is received at the branch', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);

    await delivery.receiveReturn(fixture.receiverId, order.id);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(20);
    expect(stock.reservedQuantity).toBe(2);

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });
    expect(allocation.status).toBe('RESERVED');

    const storedDelivery = await prisma.delivery.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(storedDelivery.status).toBe('RETURNED');
    expect(storedDelivery.returnReceivedById).toBe(fixture.receiverId);
    expect(
      await prisma.orderEvent.count({ where: { orderId: order.id, type: 'RETURN_RECEIVED' } }),
    ).toBe(1);
  });

  it('releases the reservation when the return is inspected with no damage', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);
    await delivery.receiveReturn(fixture.receiverId, order.id);
    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });

    await delivery.inspectReturn(fixture.receiverId, order.id, {
      items: [{ allocationId: allocation.id, damagedQuantity: 0 }],
    });

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(20);
    expect(stock.reservedQuantity).toBe(0);

    const stored = await prisma.orderItemAllocation.findUniqueOrThrow({ where: { id: allocation.id } });
    expect(stored.status).toBe('RELEASED');
    expect(stored.releasedAt).not.toBeNull();
    expect(stored.damagedQuantity).toBe(0);
    expect(await prisma.stockMovement.count({ where: { type: 'DAMAGED' } })).toBe(0);
  });

  it('deducts damaged units and records a DAMAGED movement on inspection', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);
    await delivery.receiveReturn(fixture.receiverId, order.id);
    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });

    await delivery.inspectReturn(fixture.receiverId, order.id, {
      items: [{ allocationId: allocation.id, damagedQuantity: 1 }],
    });

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(19);
    expect(stock.reservedQuantity).toBe(0);

    const movement = await prisma.stockMovement.findFirstOrThrow({ where: { type: 'DAMAGED' } });
    expect(movement.quantity).toBe(1);
    expect(movement.quantityBefore).toBe(20);
    expect(movement.quantityAfter).toBe(19);

    const stored = await prisma.orderItemAllocation.findUniqueOrThrow({ where: { id: allocation.id } });
    expect(stored.damagedQuantity).toBe(1);
    expect(stored.status).toBe('RELEASED');
  });

  it('rejects an inspection that reports more damaged units than allocated', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);
    await delivery.receiveReturn(fixture.receiverId, order.id);
    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });

    await expect(
      delivery.inspectReturn(fixture.receiverId, order.id, {
        items: [{ allocationId: allocation.id, damagedQuantity: 3 }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('applies one sale when two confirmations race with the same OTP', async () => {
    const { order, otp } = await runningTrip(2);

    const results = await Promise.allSettled([
      delivery.confirmDelivery(fixture.driverId, order.id, { otp }),
      delivery.confirmDelivery(fixture.driverId, order.id, { otp }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.sales.count()).toBe(1);

    const stock = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(stock.quantity).toBe(18);
    expect(stock.reservedQuantity).toBe(0);
    expect(await prisma.stockMovement.count({ where: { type: 'SALE' } })).toBe(1);
  });

  it('restores stock once when two inspections race', async () => {
    const { order } = await runningTrip(2);
    await delivery.failDelivery(fixture.driverId, order.id, {
      failureReason: 'CUSTOMER_UNREACHABLE',
      failureNotes: 'No answer',
    });
    const trip = await prisma.deliveryTrip.findFirstOrThrow();
    await delivery.returnTripToBranch(fixture.driverId, trip.id);
    await delivery.receiveReturn(fixture.receiverId, order.id);
    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
    });
    const items = [{ allocationId: allocation.id, damagedQuantity: 0 }];

    const results = await Promise.allSettled([
      delivery.inspectReturn(fixture.receiverId, order.id, { items }),
      delivery.inspectReturn(fixture.receiverId, order.id, { items }),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);

    const stock = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId },
    });
    expect(stock.quantity).toBe(20);
    expect(stock.reservedQuantity).toBe(0);
    expect(
      await prisma.orderEvent.count({ where: { orderId: order.id, type: 'INSPECTION_RESULT' } }),
    ).toBe(1);
  });
});
