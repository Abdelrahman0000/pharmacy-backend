import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import {
  PERMISSIONS,
  seedBranch,
  seedCustomer,
  seedDeliveryAgent,
  seedDeliverySetup,
  seedStaff,
} from './support/fixtures.js';
import { httpFor, placeOrder, type PlacedOrder } from './support/orders.js';
import { createZone, createZoneRate } from '../integration/support/factories.js';

const prisma = createClient();

let ctx: TestApplication;
let http: ReturnType<typeof httpFor>;

beforeAll(async () => {
  ctx = await createTestApplication();
  http = httpFor(ctx.app);
});

afterAll(async () => {
  await ctx.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

type Rig = {
  setup: Awaited<ReturnType<typeof seedDeliverySetup>>;
  order: PlacedOrder;
  manager: { id: number; token: string };
  agent: { id: number; token: string };
  tripId: number;
};

async function rig(options: { quantity?: number } = {}): Promise<Rig> {
  const setup = await seedDeliverySetup(prisma, options);
  const order = await placeOrder(ctx.app, setup);

  const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
    branchId: setup.branchId,
    permissions: [
      PERMISSIONS.VIEW_ORDERS,
      PERMISSIONS.MANAGE_ORDERS,
      PERMISSIONS.MANAGE_DELIVERY,
      PERMISSIONS.PROCESS_DELIVERY_RETURNS,
    ],
  });

  const agent = await seedDeliveryAgent(prisma, setup.branchId);

  await http
    .patch(`/orders/${order.id}/prepare`)
    .set(bearer(manager.token))
    .expect(200);
  await http.patch(`/orders/${order.id}/ready`).set(bearer(manager.token)).expect(200);

  const trip = await http
    .post('/delivery/trips')
    .set(bearer(manager.token))
    .send({ branchId: setup.branchId, driverId: agent.id, orderIds: [order.id] })
    .expect(201);

  return { setup, order, manager, agent, tripId: trip.body.id };
}

async function startTrip(r: Rig) {
  await http
    .patch(`/delivery/trips/${r.tripId}/start`)
    .set(bearer(r.agent.token))
    .expect(200);
}

describe('E2E delivery: zones', () => {
  it('creates, reads, updates and deactivates a zone', async () => {
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_BRANCHES],
    });

    const created = await http
      .post('/delivery/zones')
      .set(bearer(manager.token))
      .send({ governorate: 'Cairo', city: 'Nasr City', name: 'Zone A' })
      .expect(201);

    await http
      .get(`/delivery/zones/${created.body.id}`)
      .set(bearer(manager.token))
      .expect(200);

    const updated = await http
      .patch(`/delivery/zones/${created.body.id}`)
      .set(bearer(manager.token))
      .send({ name: 'Zone A2' })
      .expect(200);

    expect(updated.body.name).toBe('Zone A2');

    await http
      .patch(`/delivery/zones/${created.body.id}/deactivate`)
      .set(bearer(manager.token))
      .expect(200);

    const stored = await prisma.deliveryZone.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { isActive: true },
    });

    expect(stored.isActive).toBe(false);
  });

  it('rejects a duplicate zone', async () => {
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_BRANCHES],
    });
    const payload = { governorate: 'Cairo', city: 'Maadi', name: 'Dup' };

    await http.post('/delivery/zones').set(bearer(manager.token)).send(payload).expect(201);

    const duplicate = await http
      .post('/delivery/zones')
      .set(bearer(manager.token))
      .send(payload);

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.message).toBe('This delivery zone already exists');
    expect(await prisma.deliveryZone.count()).toBe(1);
  });

  it('requires the branch management permission to create zones', async () => {
    const customer = await seedCustomer(prisma);
    const before = await prisma.deliveryZone.count();

    await http
      .post('/delivery/zones')
      .set(bearer(customer.token))
      .send({ governorate: 'Cairo', city: 'X', name: 'Y' })
      .expect(403);

    expect(await prisma.deliveryZone.count()).toBe(before);
  });
});

describe('E2E delivery: customer addresses', () => {
  it('creates an address and keeps only one primary', async () => {
    const customer = await seedCustomer(prisma, { withAddress: false });
    const zone = await createZone(prisma);

    const first = await http
      .post('/delivery/addresses')
      .set(bearer(customer.token))
      .send({
        zoneId: zone.id,
        street: 'First',
        buildingNumber: '1',
        latitude: 30.04,
        longitude: 31.23,
        isPrimary: true,
      })
      .expect(201);

    const second = await http
      .post('/delivery/addresses')
      .set(bearer(customer.token))
      .send({
        zoneId: zone.id,
        street: 'Second',
        buildingNumber: '2',
        latitude: 30.05,
        longitude: 31.24,
        isPrimary: true,
      })
      .expect(201);

    const rows = await prisma.userAddress.findMany({
      where: { userId: customer.id },
      select: { id: true, isPrimary: true },
    });

    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.isPrimary)).toHaveLength(1);
    expect(rows.find((row) => row.isPrimary)?.id).toBe(second.body.id);
    expect(rows.find((row) => row.id === first.body.id)?.isPrimary).toBe(false);
  });

  it('rejects an inactive zone', async () => {
    const customer = await seedCustomer(prisma, { withAddress: false });
    const zone = await createZone(prisma, false);

    const response = await http
      .post('/delivery/addresses')
      .set(bearer(customer.token))
      .send({
        zoneId: zone.id,
        street: 'Nowhere',
        buildingNumber: '1',
        latitude: 30.04,
        longitude: 31.23,
      });

    expect(response.status).toBe(400);
    expect(await prisma.userAddress.count()).toBe(0);
  });

  it('rejects an unknown zone', async () => {
    const customer = await seedCustomer(prisma, { withAddress: false });

    const response = await http
      .post('/delivery/addresses')
      .set(bearer(customer.token))
      .send({
        zoneId: 999999,
        street: 'Nowhere',
        buildingNumber: '1',
        latitude: 30.04,
        longitude: 31.23,
      });

    expect(response.status).toBe(404);
  });

  it('updates and deletes the caller own address', async () => {
    const customer = await seedCustomer(prisma);

    const updated = await http
      .patch(`/delivery/addresses/${customer.addressId}`)
      .set(bearer(customer.token))
      .send({ street: 'New Street' })
      .expect(200);

    expect(updated.body.street).toBe('New Street');

    await http
      .delete(`/delivery/addresses/${customer.addressId}`)
      .set(bearer(customer.token))
      .expect(200);

    expect(
      await prisma.userAddress.count({ where: { id: customer.addressId } }),
    ).toBe(0);
  });
});

describe('E2E delivery: branch recommendations', () => {
  it('recommends a branch that stocks the items and serves the zone', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });

    const response = await http
      .post('/delivery/branches/recommendations')
      .set(bearer(setup.customer.token))
      .send({
        addressId: setup.customer.addressId,
        items: [{ productId: setup.stock.productId, quantity: 2 }],
      })
      .expect(201);

    expect(response.body.hasAvailableBranch).toBe(true);
    expect(response.body.zoneId).toBe(setup.zoneId);
    expect(
      response.body.recommendedBranch.branchId ?? response.body.recommendedBranch.branch?.id,
    ).toBe(setup.branchId);
  });

  it('returns no branch when the requested quantity exceeds stock', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 1 });

    const response = await http
      .post('/delivery/branches/recommendations')
      .set(bearer(setup.customer.token))
      .send({
        addressId: setup.customer.addressId,
        items: [{ productId: setup.stock.productId, quantity: 5 }],
      });

    expect(response.status).toBe(201);

    expect(response.body.hasAvailableBranch).toBe(false);
    expect(response.body.recommendedBranch).toBeNull();
  });

  it('returns no branch when the zone has no rate for the branch', async () => {
    const setup = await seedDeliverySetup(prisma, { services: [] });

    const response = await http
      .post('/delivery/branches/recommendations')
      .set(bearer(setup.customer.token))
      .send({
        addressId: setup.customer.addressId,
        items: [{ productId: setup.stock.productId, quantity: 1 }],
      })
      .expect(201);

    expect(response.body.hasAvailableBranch).toBe(false);
    expect(response.body.recommendedBranch).toBeNull();
  });

  it('rejects another customer address', async () => {
    const setup = await seedDeliverySetup(prisma);
    const intruder = await seedCustomer(prisma, {
      zoneId: setup.zoneId,
      withAddress: false,
    });

    const response = await http
      .post('/delivery/branches/recommendations')
      .set(bearer(intruder.token))
      .send({
        addressId: setup.customer.addressId,
        items: [{ productId: setup.stock.productId, quantity: 1 }],
      });

    expect(response.status).toBe(404);
  });
});

describe('E2E delivery: trips and driver assignment', () => {
  it('assigns the order to a trip and marks the delivery assigned', async () => {
    const r = await rig();

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { status: true, tripId: true },
    });

    expect(delivery.status).toBe('ASSIGNED');
    expect(delivery.tripId).toBe(r.tripId);

    const trip = await prisma.deliveryTrip.findUniqueOrThrow({
      where: { id: r.tripId },
      select: { status: true, driverId: true, branchId: true },
    });

    expect(trip.status).toBe('PLANNED');
    expect(trip.driverId).toBe(r.agent.id);
    expect(trip.branchId).toBe(r.setup.branchId);
  });

  it('refuses a second trip for an order that already has one', async () => {
    const r = await rig();

    const response = await http
      .post('/delivery/trips')
      .set(bearer(r.manager.token))
      .send({
        branchId: r.setup.branchId,
        driverId: r.agent.id,
        orderIds: [r.order.id],
      });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await prisma.deliveryTrip.count()).toBe(1);
  });

  it('refuses to assign an order that is not ready for delivery', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.MANAGE_DELIVERY],
    });
    const agent = await seedDeliveryAgent(prisma, setup.branchId);

    const response = await http
      .post('/delivery/trips')
      .set(bearer(manager.token))
      .send({ branchId: setup.branchId, driverId: agent.id, orderIds: [order.id] });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.deliveryTrip.count()).toBe(0);
  });

  it('refuses to assign an order from another branch', async () => {
    const r = await rig();
    const otherSetup = await seedDeliverySetup(prisma);
    const otherOrder = await placeOrder(ctx.app, otherSetup);

    await http
      .patch(`/orders/${otherOrder.id}/prepare`)
      .set(bearer(r.manager.token))
      .expect(404);

    const response = await http
      .post('/delivery/trips')
      .set(bearer(r.manager.token))
      .send({
        branchId: r.setup.branchId,
        driverId: r.agent.id,
        orderIds: [otherOrder.id],
      });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await prisma.deliveryTrip.count()).toBe(1);
  });

  it('requires the delivery management permission', async () => {
    const r = await rig();
    const cashier = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: r.setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http
      .post('/delivery/trips')
      .set(bearer(cashier.token))
      .send({ branchId: r.setup.branchId, driverId: r.agent.id, orderIds: [r.order.id] })
      .expect(403);
  });
});

describe('E2E delivery: OTP confirmation', () => {
  it('sends an OTP on trip start and confirms delivery, creating a sale', async () => {
    const r = await rig({ quantity: 2 });
    await startTrip(r);

    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);
    expect(otp).toMatch(/^\d{6}$/);

    const confirmed = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp })
      .expect(200);

    expect(confirmed.body).toBeDefined();

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: r.order.id },
      select: { status: true },
    });
    expect(order.status).toBe('DELIVERED');

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { status: true, otpHash: true, otpVerifiedAt: true },
    });
    expect(delivery.status).toBe('DELIVERED');
    expect(delivery.otpHash).toBeNull();
    expect(delivery.otpVerifiedAt).not.toBeNull();

    const sale = await prisma.sales.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { status: true, invoiceNumber: true, totalAmount: true },
    });
    expect(sale.status).toBe('COMPLETED');
    expect(sale.invoiceNumber).toBe(`DEL-${r.order.orderNumber}`);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: r.setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });
    expect(inventory.quantity).toBe(1);
    expect(inventory.reservedQuantity).toBe(0);

    const movements = await prisma.stockMovement.findMany({
      where: { type: 'SALE' },
      select: { quantity: true },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0].quantity).toBe(1);

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: r.order.id } },
      select: { status: true },
    });
    expect(allocation.status).toBe('CONSUMED');
  });

  it('rejects a wrong OTP without consuming anything', async () => {
    const r = await rig();
    await startTrip(r);

    const response = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp: '000000' });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { status: true, otpAttempts: true },
    });

    expect(delivery.status).toBe('PICKED_UP');
    expect(delivery.otpAttempts).toBe(1);
    expect(await prisma.sales.count()).toBe(0);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: r.setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(1);
  });

  it('locks the OTP after five wrong attempts', async () => {
    const r = await rig();
    await startTrip(r);

    for (let attempt = 0; attempt < 5; attempt++) {
      await http
        .patch(`/delivery/orders/${r.order.id}/confirm`)
        .set(bearer(r.agent.token))
        .send({ otp: '111111' });
    }

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { otpAttempts: true, otpHash: true },
    });

    expect(delivery.otpAttempts).toBeGreaterThanOrEqual(5);
    expect(delivery.otpHash).toBeNull();

    const correct = ctx.email.latestDeliveryOtp(r.order.orderNumber);
    const locked = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp: correct });

    expect(locked.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.sales.count()).toBe(0);
    expect(
      await prisma.orderEvent.count({ where: { orderId: r.order.id, type: 'OTP_LOCKED' } }),
    ).toBe(1);
  });

  it('keeps the OTP non-expiring and never returns it over HTTP', async () => {
    const r = await rig();

    const started = await http
      .patch(`/delivery/trips/${r.tripId}/start`)
      .set(bearer(r.agent.token))
      .expect(200);

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { otpHash: true, otpExpiresAt: true },
    });

    expect(delivery.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(delivery.otpExpiresAt).toBeNull();

    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);
    const secret = process.env.DELIVERY_OTP_SECRET as string;

    const startedBody = JSON.stringify(started.body);

    expect(startedBody).not.toContain('otpHash');
    expect(startedBody).not.toContain(delivery.otpHash);
    expect(startedBody).not.toContain(secret);

    const confirmed = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp })
      .expect(200);

    const confirmedBody = JSON.stringify(confirmed.body);

    expect(confirmedBody).not.toContain('otpHash');
    expect(confirmedBody).not.toContain(secret);

    const afterConfirm = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { otpHash: true, otpExpiresAt: true },
    });

    expect(afterConfirm.otpHash).toBeNull();
  });

  it('rejects a malformed OTP payload', async () => {
    const r = await rig();
    await startTrip(r);

    const response = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp: '12345' });

    expect(response.status).toBe(400);
  });

  it('refuses confirmation by a driver who does not own the trip', async () => {
    const r = await rig();
    await startTrip(r);

    const intruder = await seedDeliveryAgent(prisma, r.setup.branchId);
    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);

    const response = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(intruder.token))
      .send({ otp });

    expect(response.status).toBe(403);
    expect(await prisma.sales.count()).toBe(0);
  });

  it('refuses confirmation before the trip starts', async () => {
    const r = await rig();
    const otp = '123456';

    const response = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Trip is not in progress');
  });

  it('refuses a second confirmation after success', async () => {
    const r = await rig();
    await startTrip(r);
    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);

    await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp })
      .expect(200);

    const again = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp });

    expect(again.status).toBe(409);
    expect(await prisma.sales.count()).toBe(1);
  });

  it('requires an on-duty driver at the trip branch', async () => {
    const r = await rig();
    await startTrip(r);
    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);

    await prisma.userBranch.updateMany({
      where: { userId: r.agent.id },
      data: { isOnDuty: false },
    });

    const response = await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp });

    expect(response.status).toBe(403);
    expect(await prisma.sales.count()).toBe(0);
  });
});

describe('E2E delivery: cash collection', () => {
  it('records cash collection once for a delivered order', async () => {
    const r = await rig();
    await startTrip(r);
    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);

    await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp })
      .expect(200);

    const collected = await http
      .patch(`/delivery/orders/${r.order.id}/collect-cash`)
      .set(bearer(r.agent.token))
      .expect(200);

    expect(collected.body).toBeDefined();

    expect(collected.body.paymentStatus).toBe('COLLECTED');

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: r.order.id },
      select: { paymentStatus: true },
    });

    expect(order.paymentStatus).toBe('COLLECTED');
  });

  it('refuses cash collection before delivery', async () => {
    const r = await rig();
    await startTrip(r);

    const response = await http
      .patch(`/delivery/orders/${r.order.id}/collect-cash`)
      .set(bearer(r.agent.token));

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Order has not been delivered');
  });

  it('refuses a second cash collection', async () => {
    const r = await rig();
    await startTrip(r);
    const otp = ctx.email.latestDeliveryOtp(r.order.orderNumber);

    await http
      .patch(`/delivery/orders/${r.order.id}/confirm`)
      .set(bearer(r.agent.token))
      .send({ otp })
      .expect(200);

    await http
      .patch(`/delivery/orders/${r.order.id}/collect-cash`)
      .set(bearer(r.agent.token))
      .expect(200);

    const again = await http
      .patch(`/delivery/orders/${r.order.id}/collect-cash`)
      .set(bearer(r.agent.token));

    expect(again.status).toBe(409);
    expect(again.body.message).toBe('Payment has already been collected');
  });
});

describe('E2E delivery: failed delivery and returns', () => {
  it('marks a delivery failed and frees the reservation for return processing', async () => {
    const r = await rig();
    await startTrip(r);

    const failed = await http
      .patch(`/delivery/orders/${r.order.id}/fail`)
      .set(bearer(r.agent.token))
      .send({ reason: 'CUSTOMER_ABSENT', notes: 'No answer' });

    expect([200, 201]).toContain(failed.status);

    const delivery = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { status: true },
    });
    expect(delivery.status).toBe('FAILED');

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: r.order.id },
      select: { status: true },
    });
    expect(order.status).not.toBe('DELIVERED');
    expect(await prisma.sales.count()).toBe(0);
  });

  it('returns the trip, receives it, inspects it and releases the stock', async () => {
    const r = await rig({ quantity: 5 });
    await startTrip(r);

    await http
      .patch(`/delivery/orders/${r.order.id}/fail`)
      .set(bearer(r.agent.token))
      .send({ reason: 'CUSTOMER_ABSENT' })
      .expect((response) => {
        expect([200, 201]).toContain(response.status);
      });

    await http
      .patch(`/delivery/trips/${r.tripId}/return`)
      .set(bearer(r.agent.token))
      .expect((response) => {
        expect([200, 201]).toContain(response.status);
      });

    await http
      .patch(`/delivery/orders/${r.order.id}/receive-return`)
      .set(bearer(r.manager.token))
      .expect((response) => {
        expect([200, 201]).toContain(response.status);
      });

    const received = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: r.order.id },
      select: { status: true },
    });
    expect(received.status).toBe('RETURNED');

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: r.order.id } },
      select: { id: true, status: true },
    });
    expect(allocation.status).toBe('RESERVED');

    const inspected = await http
      .patch(`/delivery/orders/${r.order.id}/inspect-return`)
      .set(bearer(r.manager.token))
      .send({ items: [{ allocationId: allocation.id, damagedQuantity: 0 }] });

    expect([200, 201]).toContain(inspected.status);

    const afterInspect = await prisma.orderItemAllocation.findUniqueOrThrow({
      where: { id: allocation.id },
      select: { status: true },
    });
    expect(afterInspect.status).toBe('RELEASED');

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: r.setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });
    expect(inventory.quantity).toBe(5);
    expect(inventory.reservedQuantity).toBe(0);

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: r.order.id },
      select: { status: true },
    });
    expect(order.status).toBe('CANCELLED');
    expect(await prisma.sales.count()).toBe(0);
  });

  it('requires the return processing permission to receive a return', async () => {
    const r = await rig();
    await startTrip(r);

    await http
      .patch(`/delivery/orders/${r.order.id}/fail`)
      .set(bearer(r.agent.token))
      .send({ reason: 'CUSTOMER_ABSENT' });

    await http.patch(`/delivery/trips/${r.tripId}/return`).set(bearer(r.agent.token));

    const cashier = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: r.setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http
      .patch(`/delivery/orders/${r.order.id}/receive-return`)
      .set(bearer(cashier.token))
      .expect(403);
  });
});

describe('E2E delivery: zone rates', () => {
  it('creates and lists a branch zone rate', async () => {
    const branch = await seedBranch(prisma);
    const zone = await createZone(prisma);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCHES],
    });

    const created = await http
      .post('/delivery/branch-zone-rates')
      .set(bearer(manager.token))
      .send({
        branchId: branch.branchId,
        zoneId: zone.id,
        service: 'STANDARD',
        fee: 20,
        minMinutes: 30,
        maxMinutes: 60,
      })
      .expect(201);

    expect(Number(created.body.fee)).toBe(20);

    const list = await http
      .get(`/delivery/branch-zone-rates?branchId=${branch.branchId}`)
      .set(bearer(manager.token))
      .expect(200);

    const rows = Array.isArray(list.body) ? list.body : list.body.data;
    expect(rows).toHaveLength(1);
  });

  it('rejects a duplicate rate for the same branch, zone and service', async () => {
    const branch = await seedBranch(prisma);
    const zone = await createZone(prisma);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCHES],
    });

    await createZoneRate(prisma, branch.branchId, zone.id, { service: 'STANDARD' });

    const response = await http
      .post('/delivery/branch-zone-rates')
      .set(bearer(manager.token))
      .send({
        branchId: branch.branchId,
        zoneId: zone.id,
        service: 'STANDARD',
        fee: 20,
        minMinutes: 30,
        maxMinutes: 60,
      });

    expect(response.status).toBe(409);
  });
});
