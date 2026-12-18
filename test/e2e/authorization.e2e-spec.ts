import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, grantPermissions, resetDatabase } from './support/database.js';
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  seedBranch,
  seedCustomer,
  seedDeliverySetup,
  seedStaff,
  seedStock,
} from './support/fixtures.js';
import { httpFor, placeOrder } from './support/orders.js';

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

describe('E2E authorization: authentication boundary', () => {
  const protectedRoutes: [string, string][] = [
    ['get', '/orders'],
    ['get', '/purchases'],
    ['get', '/suppliers'],
    ['get', '/users'],
    ['get', '/users/me'],
    ['get', '/cart'],
    ['get', '/notifications'],
    ['get', '/notifications/unread-count'],
    ['get', '/inventory/requests'],
    ['get', '/inventory/movements'],
    ['get', '/batches'],
    ['get', '/delivery/addresses'],
    ['post', '/delivery/branches/recommendations'],
  ];

  it.each(protectedRoutes)('rejects unauthenticated %s %s', async (method, path) => {
    const response =
      method === 'get'
        ? await http.get(path)
        : await http.post(path).send({});

    expect(response.status).toBe(401);
  });

  it('rejects an authenticated user with no token on a write route', async () => {
    const response = await http.post('/products').send({
      name: 'No Auth',
      activeIngredient: 'x',
      strength: '1mg',
      dosageForm: 'Tablet',
      manufacturer: 'Acme',
    });

    expect(response.status).toBe(401);
  });
});

describe('E2E authorization: role and permission enforcement', () => {
  it('denies a customer access to staff-only order management', async () => {
    const customer = await seedCustomer(prisma);

    const response = await http.get('/orders').set(bearer(customer.token));

    expect(response.status).toBe(403);
  });

  it('keeps the order service closed to a customer even when the permission is granted', async () => {
    const customer = await seedCustomer(prisma);
    await grantPermissions(prisma, customer.roleId, [PERMISSIONS.VIEW_ORDERS]);

    const response = await http.get('/orders').set(bearer(customer.token));

    expect(response.status).toBe(403);
    expect(response.body.message).toBe('You are not allowed to manage orders');
  });

  it('denies an employee without the permission', async () => {
    const staff = await seedStaff(prisma, 'EMPLOYEE', { permissions: [] });

    const response = await http.get('/orders').set(bearer(staff.token));

    expect(response.status).toBe(403);
    expect(response.body.message).toBe(
      'You do not have permission to access this resource',
    );
  });

  it('grants an employee holding the permission', async () => {
    const staff = await seedStaff(prisma, 'EMPLOYEE', {
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    const response = await http.get('/orders').set(bearer(staff.token));

    expect(response.status).toBe(200);
    expect(response.body.data ?? response.body).toBeInstanceOf(Array);
  });

  it('requires every declared permission, not just one', async () => {
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http.get('/orders').set(bearer(staff.token)).expect(200);

    const prepare = await http
      .patch('/orders/1/prepare')
      .set(bearer(staff.token));

    expect(prepare.status).toBe(403);
  });

  it('ignores a deactivated permission', async () => {
    const staff = await seedStaff(prisma, 'EMPLOYEE', {
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http.get('/orders').set(bearer(staff.token)).expect(200);

    await prisma.permission.update({
      where: { code: PERMISSIONS.VIEW_ORDERS },
      data: { isActive: false },
    });

    const response = await http.get('/orders').set(bearer(staff.token));

    expect(response.status).toBe(403);
  });

  it('does not leak permissions across roles', async () => {
    const granted = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.VIEW_PURCHASES],
    });
    const other = await seedStaff(prisma, 'EMPLOYEE', { permissions: [] });

    await http.get('/purchases').set(bearer(granted.token)).expect(200);

    const denied = await http.get('/purchases').set(bearer(other.token));
    expect(denied.status).toBe(403);
  });

  it('denies a customer the product management surface', async () => {
    const customer = await seedCustomer(prisma);

    await http.get('/products').expect(200);
    await http.get('/products/manage/1').set(bearer(customer.token)).expect(403);
    await http
      .post('/products')
      .set(bearer(customer.token))
      .send({
        name: 'Forbidden',
        activeIngredient: 'x',
        strength: '1mg',
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
      })
      .expect(403);

    expect(await prisma.product.count()).toBe(0);
  });

  it('denies access when the role itself is deactivated', async () => {
    const staff = await seedStaff(prisma, 'EMPLOYEE', {
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await prisma.role.update({
      where: { id: staff.roleId },
      data: { isActive: false },
    });

    const response = await http.get('/orders').set(bearer(staff.token));

    expect(response.status).toBe(401);
  });
});

describe('E2E authorization: branch scope', () => {
  it('scopes a branch manager to their own branch', async () => {
    const setupA = await seedDeliverySetup(prisma);
    const setupB = await seedDeliverySetup(prisma);

    const orderA = await placeOrder(ctx.app, setupA);
    const orderB = await placeOrder(ctx.app, setupB);

    const managerA = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setupA.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    const list = await http.get('/orders').set(bearer(managerA.token)).expect(200);
    const ids = (list.body.data as { id: number }[]).map((order) => order.id);

    expect(ids).toContain(orderA.id);
    expect(ids).not.toContain(orderB.id);

    await http.get(`/orders/${orderA.id}`).set(bearer(managerA.token)).expect(200);

    const foreign = await http
      .get(`/orders/${orderB.id}`)
      .set(bearer(managerA.token));

    expect(foreign.status).toBe(404);

    const filtered = await http
      .get(`/orders?branchId=${setupB.branchId}`)
      .set(bearer(managerA.token));

    expect(filtered.status).toBe(403);
  });

  it('gives a multi-branch manager access to exactly their assigned branches', async () => {
    const setupA = await seedDeliverySetup(prisma);
    const setupB = await seedDeliverySetup(prisma);
    const setupC = await seedDeliverySetup(prisma);

    const orderA = await placeOrder(ctx.app, setupA);
    const orderB = await placeOrder(ctx.app, setupB);
    const orderC = await placeOrder(ctx.app, setupC);

    const manager = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: setupA.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await prisma.userBranch.create({
      data: { userId: manager.id, branchId: setupB.branchId, isOnDuty: true },
    });

    const list = await http.get('/orders').set(bearer(manager.token)).expect(200);
    const ids = (list.body.data as { id: number }[]).map((order) => order.id);

    expect(ids).toContain(orderA.id);
    expect(ids).toContain(orderB.id);
    expect(ids).not.toContain(orderC.id);

    await http.get(`/orders/${orderC.id}`).set(bearer(manager.token)).expect(404);
  });

  it('lets a company owner read every branch without an assignment', async () => {
    const setupA = await seedDeliverySetup(prisma);
    const setupB = await seedDeliverySetup(prisma);

    const orderA = await placeOrder(ctx.app, setupA);
    const orderB = await placeOrder(ctx.app, setupB);

    const owner = await seedStaff(prisma, 'COMPANY_OWNER', {
      assignBranch: false,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    const list = await http.get('/orders').set(bearer(owner.token)).expect(200);
    const ids = (list.body.data as { id: number }[]).map((order) => order.id);

    expect(ids).toContain(orderA.id);
    expect(ids).toContain(orderB.id);
  });

  it('drops access when a branch assignment has ended', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);

    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http.get(`/orders/${order.id}`).set(bearer(manager.token)).expect(200);

    await prisma.userBranch.updateMany({
      where: { userId: manager.id },
      data: { endedAt: new Date() },
    });

    await http.get(`/orders/${order.id}`).set(bearer(manager.token)).expect(404);
  });

  it('drops access when the assigned branch is deactivated', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);

    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await prisma.branch.update({
      where: { id: setup.branchId },
      data: { isActive: false },
    });

    await http.get(`/orders/${order.id}`).set(bearer(manager.token)).expect(404);
  });

  it('rejects an inactive staff account even with valid permissions', async () => {
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: ALL_PERMISSIONS,
      isActive: false,
    });

    const response = await http.get('/orders').set(bearer(staff.token));

    expect(response.status).toBe(401);
  });
});

describe('E2E authorization: customer data isolation', () => {
  it('never returns another customer cart', async () => {
    const setup = await seedDeliverySetup(prisma);
    const other = await seedCustomer(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({
        branchId: setup.branchId,
        productId: setup.stock.productId,
        quantity: 2,
      })
      .expect(201);

    const mine = await http.get('/cart').set(bearer(setup.customer.token)).expect(200);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.userId).toBe(setup.customer.id);

    const theirs = await http.get('/cart').set(bearer(other.token)).expect(200);
    expect(theirs.body.items ?? []).toHaveLength(0);
    expect(theirs.body.userId ?? other.id).toBe(other.id);
  });

  it('prevents reading or mutating another customer address', async () => {
    const owner = await seedCustomer(prisma);
    const intruder = await seedCustomer(prisma, {
      zoneId: owner.zoneId,
      withAddress: false,
    });

    const list = await http
      .get('/delivery/addresses')
      .set(bearer(intruder.token))
      .expect(200);

    expect(list.body).toHaveLength(0);

    await http
      .patch(`/delivery/addresses/${owner.addressId}`)
      .set(bearer(intruder.token))
      .send({ street: 'Hijacked' })
      .expect(404);

    await http
      .delete(`/delivery/addresses/${owner.addressId}`)
      .set(bearer(intruder.token))
      .expect(404);

    const stored = await prisma.userAddress.findUniqueOrThrow({
      where: { id: owner.addressId },
      select: { street: true },
    });

    expect(stored.street).toBe('Tahrir');
  });

  it('prevents a customer from reading another customer private profile', async () => {
    const owner = await seedCustomer(prisma);
    const intruder = await seedCustomer(prisma);

    const response = await http
      .get(`/users/${owner.id}`)
      .set(bearer(intruder.token));

    expect(response.status).toBe(403);
  });

  it('returns only the caller own profile on /users/me', async () => {
    const customer = await seedCustomer(prisma);
    const other = await seedCustomer(prisma);

    const response = await http.get('/users/me').set(bearer(customer.token)).expect(200);

    expect(response.body.id).toBe(customer.id);
    expect(response.body.id).not.toBe(other.id);
    expect(response.body).not.toHaveProperty('password');
  });
});

describe('E2E authorization: privilege escalation through payloads', () => {
  it('rejects role, branch and ownership fields on customer-facing writes', async () => {
    const setup = await seedDeliverySetup(prisma);
    const branch = await seedBranch(prisma);

    const cartWithRole = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({
        branchId: setup.branchId,
        productId: setup.stock.productId,
        quantity: 1,
        userId: setup.customer.id + 1,
        roleId: 1,
      });

    expect(cartWithRole.status).toBe(400);
    expect(await prisma.cartItem.count()).toBe(0);

    const addressWithOwner = await http
      .post('/delivery/addresses')
      .set(bearer(setup.customer.token))
      .send({
        zoneId: setup.zoneId,
        street: 'Street',
        buildingNumber: '1',
        latitude: 30.04,
        longitude: 31.23,
        userId: setup.customer.id + 1,
      });

    expect(addressWithOwner.status).toBe(400);

    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const stockInWithActor = await http
      .post('/inventory/stock-in')
      .set(bearer(setup.customer.token))
      .send({
        branchId: branch.branchId,
        batchId: stock.batchId,
        quantity: 5,
        userId: setup.customer.id,
      });

    expect(stockInWithActor.status).toBe(403);
    expect(stock.batchId).toBeGreaterThan(0);
    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { branchId_batchId: { branchId: branch.branchId, batchId: stock.batchId } },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(5);
  });

  it('rejects an unknown field on a staff write instead of applying it', async () => {
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS],
    });

    const response = await http
      .post('/products')
      .set(bearer(staff.token))
      .send({
        name: 'Legit Product',
        activeIngredient: 'Ibuprofen',
        strength: '200mg',
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
        isDeleted: true,
      });

    expect(response.status).toBe(400);
    expect(await prisma.product.count({ where: { name: 'Legit Product' } })).toBe(0);
  });
});
