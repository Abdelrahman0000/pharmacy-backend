import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { CartService } from '../../src/cart/cart.service.js';
import { CheckoutService } from '../../src/checkout/checkout.service.js';
import { DeliveryService } from '../../src/delivery/delivery.service.js';
import { EmailService } from '../../src/email/email.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import { OrdersService } from '../../src/orders/orders.service.js';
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
import { cairoClockAt } from './support/clock.js';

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
const checkout = new CheckoutService(client, notifications, cairoClockAt(10, 0));
const orders = new OrdersService(client, notifications);
const delivery = new DeliveryService(
  client,
  new InventoryService(client),
  emailStub,
  config,
  notifications,
);

const FIXED_NOW = new Date('2026-06-17T09:00:00.000Z');

let app: INestApplication;
let jwt: JwtService;

type Fixture = {
  branchId: number;
  productId: number;
  batchId: number;
  customerId: number;
  customerEmail: string;
  addressId: number;
  managerId: number;
  driverId: number;
  customerToken: string;
  managerToken: string;
  driverToken: string;
};

let f: Fixture;

function tokenFor(user: { id: number; email: string }, roleId: number) {
  return jwt.sign({ sub: user.id, email: user.email, roleId });
}

function otpCalls() {
  return (
    emailStub.sendDeliveryOtpEmail as unknown as {
      mock: { calls: unknown[][] };
    }
  ).mock.calls;
}

function otpAt(index: number) {
  return otpCalls()[index][1] as string;
}

function lastOtp() {
  const calls = otpCalls();
  return calls[calls.length - 1][1] as string;
}

function collectOtpKeys(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      collectOtpKeys(entry, `${path}[${index}]`),
    );
  }

  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, entry]) => [
        ...(/otp/i.test(key) &&
        !/^(otp(EmailFailures|SentAt|ExpiresAt|Attempts|VerifiedAt)|invalidOtp)$/.test(
          key,
        )
          ? [`${path}.${key}`]
          : []),
        ...collectOtpKeys(entry, `${path}.${key}`),
      ],
    );
  }

  return [];
}

function collectValuesForKey(value: unknown, key: string): unknown[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => collectValuesForKey(entry, key));
  }

  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([entryKey, entry]) =>
        entryKey === key ? [entry] : collectValuesForKey(entry, key),
    );
  }

  return [];
}

const capturedLogs: string[] = [];

function captureApplicationLogs() {
  for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation(((
      ...args: unknown[]
    ) => {
      capturedLogs.push(args.map((arg) => String(arg)).join(' '));
    }) as never);
  }
}

async function buildFixture() {
  const managerRole = await createRole(prisma, 'BRANCH_MANAGER');
  const driverRole = await createRole(prisma, 'DRIVER');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, {
    sellingPrice: '30.00',
  });

  const zone = await createZone(prisma);
  const customer = await createUser(prisma, customerRole.id);
  const address = await createAddress(prisma, customer.id, zone.id);
  await createZoneRate(prisma, branch.id, zone.id, {
    service: 'STANDARD',
    fee: '10.00',
  });
  await prisma.branchSchedule.create({
    data: {
      branchId: branch.id,
      dayOfWeek: cairoDayOfWeek(),
      opensAtMinutes: 0,
      closesAtMinutes: 1439,
    },
  });

  const batch = await createBatch(prisma, product.id, {
    expiryDate: daysFromNow(400),
  });
  await createInventory(prisma, branch.id, batch.id, 20);

  const permission = await prisma.permission.create({
    data: { code: 'MANAGE_DELIVERY', name: 'Manage delivery' },
  });
  await prisma.rolePermission.create({
    data: { roleId: managerRole.id, permissionId: permission.id },
  });

  const jobTitle = await createJobTitle(prisma, 'DELIVERY_AGENT');
  const manager = await createUser(prisma, managerRole.id);
  const driver = await createUser(prisma, driverRole.id);
  await assignBranch(prisma, manager.id, branch.id);
  await assignBranch(prisma, driver.id, branch.id);
  await assignJobTitle(prisma, driver.id, jobTitle.id);

  f = {
    branchId: branch.id,
    productId: product.id,
    batchId: batch.id,
    customerId: customer.id,
    customerEmail: customer.email,
    addressId: address.id,
    managerId: manager.id,
    driverId: driver.id,
    customerToken: tokenFor(customer, customerRole.id),
    managerToken: tokenFor(manager, managerRole.id),
    driverToken: tokenFor(driver, driverRole.id),
  };
}

async function readyOrder(quantity = 2) {
  await cart.addItem(f.customerId, {
    branchId: f.branchId,
    productId: f.productId,
    quantity,
  });
  const order = await checkout.checkout(
    f.customerId,
    `key-${Date.now()}-${Math.random()}`,
    {
      addressId: f.addressId,
      service: 'STANDARD',
      recipientName: 'Recipient',
      recipientPhone: '+201000000000',
    },
  );
  await orders.startPreparation(f.managerId, order!.id);
  await orders.markReady(f.managerId, order!.id);
  return order!;
}

async function plannedTrip() {
  const order = await readyOrder();
  const trip = await delivery.createTrip(f.managerId, {
    branchId: f.branchId,
    driverId: f.driverId,
    orderIds: [order.id],
  });
  return { order, trip };
}

function startTripRequest(tripId: number) {
  return request(app.getHttpServer())
    .patch(`/delivery/trips/${tripId}/start`)
    .set('Authorization', `Bearer ${f.driverToken}`)
    .send({});
}

function createTripRequest(payload: {
  branchId: number;
  driverId: number;
  orderIds: number[];
}) {
  return request(app.getHttpServer())
    .post('/delivery/trips')
    .set('Authorization', `Bearer ${f.managerToken}`)
    .send(payload);
}

function resendRequest(orderId: number) {
  return request(app.getHttpServer())
    .patch(`/delivery/orders/${orderId}/resend-otp`)
    .set('Authorization', `Bearer ${f.driverToken}`)
    .send({});
}

function confirmRequest(orderId: number, otp: string) {
  return request(app.getHttpServer())
    .patch(`/delivery/orders/${orderId}/confirm`)
    .set('Authorization', `Bearer ${f.driverToken}`)
    .send({ otp });
}

async function ageOtpSendStamp(orderId: number) {
  await prisma.delivery.updateMany({
    where: { orderId },
    data: { otpSentAt: new Date(FIXED_NOW.getTime() - 120_000) },
  });
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EmailService)
    .useValue(emailStub)
    .compile();

  app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();

  jwt = new JwtService({ secret: process.env.JWT_SECRET });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  vi.useFakeTimers({
    now: FIXED_NOW,
    shouldAdvanceTime: true,
    toFake: ['Date'],
  });
  await truncateAll(prisma);
  vi.clearAllMocks();
  capturedLogs.length = 0;
  captureApplicationLogs();
  await buildFixture();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Delivery OTP exposure over HTTP', () => {
  it('does not expose OTP material when a trip is created', async () => {
    const order = await readyOrder();

    const response = await createTripRequest({
      branchId: f.branchId,
      driverId: f.driverId,
      orderIds: [order.id],
    }).expect(201);

    expect(response.body.id).toEqual(expect.any(Number));
    expect(response.body.branchId).toBe(f.branchId);
    expect(response.body.driverId).toBe(f.driverId);
    expect(response.body.status).toBe('PLANNED');
    expect(response.body.driver).toEqual(
      expect.objectContaining({ id: f.driverId }),
    );
    expect(response.body.deliveries).toHaveLength(1);
    expect(response.body.deliveries[0]).toEqual(
      expect.objectContaining({
        orderId: order.id,
        stopOrder: 1,
        status: 'ASSIGNED',
      }),
    );
    expect(response.body.deliveries[0].order).toEqual(
      expect.objectContaining({
        id: order.id,
        orderNumber: order.orderNumber,
        totalAmount: expect.anything(),
        paymentMethod: 'CASH_ON_DELIVERY',
      }),
    );

    const body = JSON.stringify(response.body);
    expect(body).not.toContain('otpEmails');
    expect(body).not.toContain('otpHash');
    expect(collectOtpKeys(response.body)).toEqual([]);
    expect(collectValuesForKey(response.body, 'otpHash')).toEqual([]);

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(stored.otpHash).toBeNull();
    expect(otpCalls()).toHaveLength(0);
  });

  it('sends the OTP to the customer email when the trip starts', async () => {
    const { order, trip } = await plannedTrip();

    await startTripRequest(trip.id).expect(200);

    const calls = otpCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(f.customerEmail);
    expect(calls[0][1]).toMatch(/^\d{6}$/);
    expect(calls[0][2]).toBe(order.orderNumber);

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    const expectedHash = createHmac('sha256', process.env.DELIVERY_OTP_SECRET!)
      .update(`${order.id}:${otpAt(0)}`)
      .digest('hex');
    expect(stored.otpHash).toBe(expectedHash);
  });

  it('does not return the plaintext OTP when the trip starts', async () => {
    const { order, trip } = await plannedTrip();

    const response = await startTripRequest(trip.id).expect(200);
    const body = JSON.stringify(response.body);

    expect(body).not.toContain(otpAt(0));
    expect(collectOtpKeys(response.body)).toEqual([]);
    expect(body).not.toContain('otpHash');

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(stored.otpHash).not.toBeNull();
  });

  it('does not return an otpEmails payload when the trip starts', async () => {
    const { trip } = await plannedTrip();

    const response = await startTripRequest(trip.id).expect(200);

    expect(response.body).not.toHaveProperty('otpEmails');
    expect(response.body).toHaveProperty('otpEmailFailures');
    expect(response.body.otpEmailFailures).toEqual([]);
    expect(collectOtpKeys(response.body)).toEqual([]);
  });

  it('does not return the plaintext OTP from the return endpoint', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const otp = otpAt(0);
    await request(app.getHttpServer())
      .patch(`/delivery/orders/${order.id}/fail`)
      .set('Authorization', `Bearer ${f.driverToken}`)
      .send({ reason: 'CUSTOMER_ABSENT' })
      .expect(200);

    const returned = await request(app.getHttpServer())
      .patch(`/delivery/trips/${trip.id}/return`)
      .set('Authorization', `Bearer ${f.driverToken}`)
      .send({})
      .expect(200);

    expect(JSON.stringify(returned.body)).not.toContain(otp);
    expect(collectOtpKeys(returned.body)).toEqual([]);
  });

  it('does not return the plaintext OTP from the fail endpoint', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const otp = otpAt(0);

    const failed = await request(app.getHttpServer())
      .patch(`/delivery/orders/${order.id}/fail`)
      .set('Authorization', `Bearer ${f.driverToken}`)
      .send({ reason: 'CUSTOMER_ABSENT' })
      .expect(200);

    expect(JSON.stringify(failed.body)).not.toContain(otp);
    expect(failed.body.delivery.otpHash).toBeNull();

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(stored.otpHash).toBeNull();
  });

  it('sends the replacement OTP when it is resent', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const original = otpAt(0);
    await ageOtpSendStamp(order.id);

    await resendRequest(order.id).expect(200);

    expect(otpCalls()).toHaveLength(2);
    expect(otpCalls()[1][0]).toBe(f.customerEmail);
    expect(lastOtp()).not.toBe(original);
    expect(lastOtp()).toMatch(/^\d{6}$/);

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    const expectedHash = createHmac('sha256', process.env.DELIVERY_OTP_SECRET!)
      .update(`${order.id}:${lastOtp()}`)
      .digest('hex');
    expect(stored.otpHash).toBe(expectedHash);
  });

  it('does not return the plaintext OTP when it is resent', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    await ageOtpSendStamp(order.id);

    const response = await resendRequest(order.id).expect(200);

    expect(Object.keys(response.body).sort()).toEqual([
      'orderId',
      'orderNumber',
      'resentAt',
    ]);
    expect(JSON.stringify(response.body)).not.toContain(lastOtp());
    expect(collectOtpKeys(response.body)).toEqual([]);
  });

  it('confirms the delivery with the OTP received by email', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const otp = otpAt(0);

    const response = await confirmRequest(order.id, otp).expect(200);

    expect(response.body.message).toBe('Delivery confirmed successfully');
    expect(response.body.invalidOtp).toBe(false);
    expect(response.body.orderId).toBe(order.id);
    expect(response.body.saleId).toEqual(expect.any(Number));
    expect(response.body.invoiceNumber).toBe(`DEL-${order.orderNumber}`);
    expect(
      new Date(response.body.deliveredAt).getTime(),
    ).toBeGreaterThanOrEqual(FIXED_NOW.getTime());
    expect(Object.keys(response.body).sort()).toEqual([
      'deliveredAt',
      'invalidOtp',
      'invoiceNumber',
      'message',
      'orderId',
      'saleId',
    ]);

    const body = JSON.stringify(response.body);
    expect(body).not.toContain(otp);
    expect(body).not.toContain('otpHash');
    expect(body).not.toContain('otpEmails');
    expect(collectOtpKeys(response.body)).toEqual([]);

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(stored.status).toBe('DELIVERED');
    expect(stored.otpHash).toBeNull();
    expect(stored.otpExpiresAt).toBeNull();
    const sale = await prisma.sales.findUniqueOrThrow({
      where: { id: response.body.saleId },
    });
    expect(sale.userId).toBe(f.customerId);
  });

  it('invalidates the previous OTP after a resend', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const original = otpAt(0);
    await ageOtpSendStamp(order.id);
    await resendRequest(order.id).expect(200);
    const replacement = lastOtp();

    await confirmRequest(order.id, original).expect(401);

    const confirmed = await confirmRequest(order.id, replacement).expect(200);
    expect(confirmed.body.message).toBe('Delivery confirmed successfully');
  });

  it('does not let a resend bypass the five attempt lockout', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const otp = otpAt(0);
    const wrong = otp === '000000' ? '111111' : '000000';

    for (let attempt = 0; attempt < 5; attempt++) {
      await confirmRequest(order.id, wrong).expect(401);
    }

    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(stored.otpAttempts).toBe(5);
    expect(stored.otpHash).toBeNull();

    await ageOtpSendStamp(order.id);
    const resend = await resendRequest(order.id).expect(409);
    expect(resend.body.message).toBe('OTP is unavailable');

    const locked = await confirmRequest(order.id, otp).expect(409);
    expect(locked.body.message).toBe('OTP is unavailable');
    expect(await prisma.sales.count()).toBe(0);
    expect(otpCalls()).toHaveLength(1);
  });

  it('does not write the OTP to application logs when an email fails', async () => {
    const { order, trip } = await plannedTrip();
    (
      emailStub.sendDeliveryOtpEmail as unknown as {
        mockRejectedValueOnce: (e: Error) => void;
      }
    ).mockRejectedValueOnce(new Error('smtp unavailable'));

    const response = await startTripRequest(trip.id).expect(200);
    const otp = otpAt(0);

    expect(response.body.otpEmailFailures).toEqual([
      { orderId: order.id, orderNumber: order.orderNumber },
    ]);
    expect(capturedLogs.length).toBeGreaterThan(0);
    expect(capturedLogs.join('\n')).toContain(
      'Failed to send delivery OTP email',
    );
    expect(capturedLogs.join('\n')).not.toContain(otp);
    expect(JSON.stringify(capturedLogs)).not.toContain(otp);
  });

  it('keeps the OTP valid until it is used and does not apply an expiry', async () => {
    const { order, trip } = await plannedTrip();
    await startTripRequest(trip.id).expect(200);
    const otp = otpAt(0);

    vi.setSystemTime(new Date(FIXED_NOW.getTime() + 60 * 60 * 24 * 30));
    const stored = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(stored.otpExpiresAt).toBeNull();

    const confirmed = await confirmRequest(order.id, otp).expect(200);
    expect(confirmed.body.message).toBe('Delivery confirmed successfully');
  });
});
