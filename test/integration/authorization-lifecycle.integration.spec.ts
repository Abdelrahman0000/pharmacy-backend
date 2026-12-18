import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { createClient, grantPermissions, truncateAll } from './support/database.js';
import { assignBranch, createBranch, createRole, createUser } from './support/factories.js';

const prisma = createClient();

let app: INestApplication;
let jwt: JwtService;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.init();
  jwt = new JwtService({ secret: process.env.JWT_SECRET });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
});

function tokenFor(user: { id: number; email: string; roleId: number }) {
  return jwt.sign({ sub: user.id, email: user.email, roleId: user.roleId });
}

async function seedEmployee(permissions: string[]) {
  const role = await createRole(prisma, 'EMPLOYEE');
  const user = await createUser(prisma, role.id);
  const branch = await createBranch(prisma);
  await assignBranch(prisma, user.id, branch.id);
  await grantPermissions(prisma, role.id, permissions);
  return { role, user, branch };
}

const listOrders = (token: string) =>
  request(app.getHttpServer()).get('/orders').set('Authorization', `Bearer ${token}`);

describe('Permission lifecycle over HTTP', () => {
  it('grants access while the permission is active', async () => {
    const { user } = await seedEmployee(['VIEW_ORDERS']);

    await listOrders(tokenFor(user)).expect(200);
  });

  it('revokes access when the permission is deactivated and restores it when reactivated', async () => {
    const { user } = await seedEmployee(['VIEW_ORDERS']);

    await prisma.permission.update({
      where: { code: 'VIEW_ORDERS' },
      data: { isActive: false },
    });
    await listOrders(tokenFor(user)).expect(403);

    await prisma.permission.update({
      where: { code: 'VIEW_ORDERS' },
      data: { isActive: true },
    });
    await listOrders(tokenFor(user)).expect(200);
  });

  it('revokes access when the role loses the permission', async () => {
    const { role, user } = await seedEmployee(['VIEW_ORDERS']);
    await listOrders(tokenFor(user)).expect(200);

    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });

    await listOrders(tokenFor(user)).expect(403);
  });

  it('revokes access when the role is deactivated', async () => {
    const { role, user } = await seedEmployee(['VIEW_ORDERS']);

    await prisma.role.update({ where: { id: role.id }, data: { isActive: false } });

    const response = await listOrders(tokenFor(user)).expect(401);
    expect(response.body.message).toBe('Role is deactivated');
  });

  it('does not leak permissions across roles', async () => {
    const { user } = await seedEmployee(['VIEW_ORDERS']);
    const otherRole = await createRole(prisma, 'BRANCH_MANAGER');
    await grantPermissions(prisma, otherRole.id, ['MANAGE_ORDERS']);

    await request(app.getHttpServer())
      .patch('/orders/1/prepare')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(403);
  });
});

describe('Branch scope lifecycle', () => {
  it('returns an empty order list once the branch assignment ends', async () => {
    const { user } = await seedEmployee(['VIEW_ORDERS']);
    const before = await listOrders(tokenFor(user)).expect(200);
    expect(before.body.data).toEqual([]);

    await prisma.userBranch.updateMany({
      where: { userId: user.id },
      data: { endedAt: new Date() },
    });

    const after = await listOrders(tokenFor(user)).expect(200);
    expect(after.body.data).toEqual([]);
  });

  it('hides a deactivated branch from the scoped listing', async () => {
    const { user, branch } = await seedEmployee(['VIEW_ORDERS']);

    await prisma.branch.update({ where: { id: branch.id }, data: { isActive: false } });

    const response = await listOrders(tokenFor(user)).expect(200);
    expect(response.body.data).toEqual([]);
  });
});

describe('UserRoleHistory data integrity', () => {
  it('records a role change and exposes it per user', async () => {
    const customerRole = await createRole(prisma, 'CUSTOMER');
    const employeeRole = await createRole(prisma, 'EMPLOYEE');
    const user = await createUser(prisma, customerRole.id);
    const actor = await createUser(prisma, employeeRole.id);

    const history = await prisma.userRoleHistory.create({
      data: {
        userId: user.id,
        oldRoleId: customerRole.id,
        newRoleId: employeeRole.id,
        changedById: actor.id,
      },
    });

    const stored = await prisma.userRoleHistory.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(1);
    expect(stored[0].oldRoleId).toBe(customerRole.id);
    expect(stored[0].newRoleId).toBe(employeeRole.id);
    expect(stored[0].changedById).toBe(actor.id);
    expect(history.changedAt).toBeInstanceOf(Date);
  });

  it('refuses history rows that reference a role that does not exist', async () => {
    const role = await createRole(prisma, 'CUSTOMER');
    const user = await createUser(prisma, role.id);

    await expect(
      prisma.userRoleHistory.create({
        data: { userId: user.id, oldRoleId: 987654, newRoleId: role.id },
      }),
    ).rejects.toThrow();
  });

  it('blocks deleting a role that is referenced by history', async () => {
    const customerRole = await createRole(prisma, 'CUSTOMER');
    const employeeRole = await createRole(prisma, 'EMPLOYEE');
    const user = await createUser(prisma, customerRole.id);
    await prisma.userRoleHistory.create({
      data: { userId: user.id, oldRoleId: customerRole.id, newRoleId: employeeRole.id },
    });

    await expect(
      prisma.role.delete({ where: { id: customerRole.id } }),
    ).rejects.toThrow();

    expect(await prisma.role.count({ where: { id: customerRole.id } })).toBe(1);
  });

  it('does not create history rows on user creation or branch assignment', async () => {
    const role = await createRole(prisma, 'EMPLOYEE');
    const user = await createUser(prisma, role.id);
    const branch = await createBranch(prisma);
    await assignBranch(prisma, user.id, branch.id);

    expect(await prisma.userRoleHistory.count()).toBe(0);
  });

  it('cascades history removal with the user', async () => {
    const customerRole = await createRole(prisma, 'CUSTOMER');
    const employeeRole = await createRole(prisma, 'EMPLOYEE');
    const user = await createUser(prisma, customerRole.id);
    await prisma.userRoleHistory.create({
      data: { userId: user.id, oldRoleId: customerRole.id, newRoleId: employeeRole.id },
    });

    await prisma.userRoleHistory.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });

    expect(await prisma.user.count({ where: { id: user.id } })).toBe(0);
  });
});

describe('Role switching', () => {
  it('applies the new role permissions immediately after a role change', async () => {
    const employeeRole = await createRole(prisma, 'EMPLOYEE');
    await grantPermissions(prisma, employeeRole.id, ['VIEW_ORDERS']);
    const customerRole = await createRole(prisma, 'CUSTOMER');
    const user = await createUser(prisma, employeeRole.id);
    const branch = await createBranch(prisma);
    await assignBranch(prisma, user.id, branch.id);

    await listOrders(tokenFor(user)).expect(200);

    await prisma.user.update({ where: { id: user.id }, data: { roleId: customerRole.id } });
    await prisma.userRoleHistory.create({
      data: {
        userId: user.id,
        oldRoleId: employeeRole.id,
        newRoleId: customerRole.id,
      },
    });

    await listOrders(tokenFor(user)).expect(403);
    expect(await prisma.userRoleHistory.count({ where: { userId: user.id } })).toBe(1);
  });
});
