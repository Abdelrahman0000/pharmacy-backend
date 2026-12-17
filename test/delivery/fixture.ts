/**
 * Shared fixture for the delivery-workflow sections (§7 onwards).
 *
 * Accounts follow the code, not the plan's labels: the codebase has no DRIVER
 * role — a driver is an EMPLOYEE account carrying the DELIVERY_AGENT job title,
 * which is exactly what every driver check in delivery.service.ts looks for.
 */
import { Harness } from './harness.js';
import { seedBase, uniq, type Base } from '../helpers/seed.js';

export type { Base } from '../helpers/seed.js';

/** The standard world from `test/helpers/seed.ts`, as the specs use it. */
export function buildBase(h: Harness): Promise<Base> {
  return seedBase(h.prisma, h.jwt);
}

export async function newDriver(
  h: Harness,
  branchId: number,
  opts: {
    isOnDuty?: boolean;
    isActive?: boolean;
    jobTitle?: string | null;
    jobTitleIsActive?: boolean;
    jobTitleEnded?: boolean;
    roleIsActive?: boolean;
  } = {},
) {
  const user = await h.createUser({
    name: `Driver ${uniq()}`,
    email: `driver-${uniq()}@test.local`,
    phone: `+20109${Math.floor(1000000 + Math.random() * 8999999)}`,
    role: 'EMPLOYEE',
    isActive: opts.isActive ?? true,
    jobTitle: opts.jobTitle === undefined ? 'DELIVERY_AGENT' : opts.jobTitle,
    jobTitleIsActive: opts.jobTitleIsActive,
    jobTitleEnded: opts.jobTitleEnded,
    branches: [{ branchId, isOnDuty: opts.isOnDuty ?? true }],
  });

  if (opts.roleIsActive === false) {
    const role = await h.prisma.role.findUniqueOrThrow({
      where: { name: 'EMPLOYEE' },
    });
    await h.prisma.role.update({
      where: { id: role.id },
      data: { isActive: false },
    });
  }

  return { user, token: await h.tokenFor(user.id) };
}

/** A ready-to-deliver order in the given branch, with a WAITING_DRIVER delivery. */
export async function makeReadyOrder(
  h: Harness,
  opts: {
    base: Base;
    branchId?: number;
    userId?: number;
    status?: string;
    withDelivery?: boolean;
    quantity?: number;
  },
) {
  const branchId = opts.branchId ?? opts.base.branch1Id;
  const productId = opts.base.productAId;

  const inventory = await h.prisma.inventory.findFirstOrThrow({
    where: { branchId, batch: { productId } },
  });

  return h.seedOrder({
    userId: opts.userId ?? opts.base.customerAId,
    branchId,
    status: opts.status ?? 'READY_FOR_DELIVERY',
    withDelivery: opts.withDelivery ?? true,
    lines: [
      {
        productId,
        batchId: inventory.batchId,
        inventoryId: inventory.id,
        quantity: opts.quantity ?? 2,
        unitPrice: 50,
      },
    ],
  });
}

/**
 * Drives one order through the real API to the state the return endpoints need:
 * trip started, delivery failed, trip returning to branch.
 */
export async function failedReturnedTrip(
  h: Harness,
  base: Base,
  opts: {
    driver?: { user: { id: number }; token: string };
    order?: { id: number };
  } = {},
) {
  const request = (await import('supertest')).default;

  const driver = opts.driver ?? (await newDriver(h, base.branch1Id));
  const order = opts.order ?? (await makeReadyOrder(h, { base }));

  const created = await request(h.http())
    .post('/delivery/trips')
    .set('Authorization', `Bearer ${base.managerAToken}`)
    .send({
      branchId: base.branch1Id,
      driverId: driver.user.id,
      orderIds: [order.id],
    });

  const started = await request(h.http())
    .patch(`/delivery/trips/${created.body.id}/start`)
    .set('Authorization', `Bearer ${driver.token}`);

  if (started.status !== 200) {
    throw new Error(`start failed: ${started.status}`);
  }

  const failed = await request(h.http())
    .patch(`/delivery/orders/${order.id}/fail`)
    .set('Authorization', `Bearer ${driver.token}`)
    .send({ reason: 'CUSTOMER_ABSENT' });

  if (failed.status !== 200) {
    throw new Error(`fail failed: ${failed.status}`);
  }

  const returned = await request(h.http())
    .patch(`/delivery/trips/${created.body.id}/return`)
    .set('Authorization', `Bearer ${driver.token}`);

  if (returned.status !== 200) {
    throw new Error(`return failed: ${returned.status}`);
  }

  return {
    driver,
    order,
    orderId: order.id,
    tripId: created.body.id as number,
  };
}
