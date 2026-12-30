import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';

import { PermissionsGuard } from '../../src/auth/guards/permissions.guard.js';
import { JwtStrategy } from '../../src/auth/strategies/jwt.strategy.js';
import { ChatAuthService } from '../../src/chat/chat-auth.service.js';
import { UsersService } from '../../src/users/users.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, grantPermissions, truncateAll } from './support/database.js';
import { assignBranch, createBranch, createRole, createUser } from './support/factories.js';

const prisma = createClient();
const users = new UsersService(prisma as unknown as PrismaService);

const config = new ConfigService({
  JWT_SECRET: process.env.JWT_SECRET,
});

const chatAuth = new ChatAuthService(prisma as unknown as PrismaService);
const strategy = new JwtStrategy(config, chatAuth);

let ownerRoleId: number;
let employeeRoleId: number;
let customerRoleId: number;

beforeEach(async () => {
  await truncateAll(prisma);
  ownerRoleId = (await createRole(prisma, 'COMPANY_OWNER')).id;
  employeeRoleId = (await createRole(prisma, 'EMPLOYEE')).id;
  customerRoleId = (await createRole(prisma, 'CUSTOMER')).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

function contextFor(user: unknown, requiredPermissions?: string[]): ExecutionContext {
  const handler = function handler() {};
  if (requiredPermissions) {
    Reflect.defineMetadata('permissions', requiredPermissions, handler);
  }

  return {
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('PermissionsGuard', () => {
  const guard = new PermissionsGuard(new Reflector(), prisma as unknown as PrismaService);

  it('allows routes without permission metadata', async () => {
    await expect(guard.canActivate(contextFor({ userId: 1, roleId: ownerRoleId }))).resolves.toBe(
      true,
    );
  });

  it('allows a role that holds every required permission', async () => {
    await grantPermissions(prisma, employeeRoleId, ['VIEW_ORDERS', 'MANAGE_ORDERS']);

    await expect(
      guard.canActivate(
        contextFor({ userId: 1, roleId: employeeRoleId }, ['VIEW_ORDERS', 'MANAGE_ORDERS']),
      ),
    ).resolves.toBe(true);
  });

  it('denies a role that holds only part of the required permissions', async () => {
    await grantPermissions(prisma, employeeRoleId, ['VIEW_ORDERS']);

    await expect(
      guard.canActivate(
        contextFor({ userId: 1, roleId: employeeRoleId }, ['VIEW_ORDERS', 'MANAGE_ORDERS']),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies a role with no permissions at all', async () => {
    await expect(
      guard.canActivate(contextFor({ userId: 1, roleId: customerRoleId }, ['VIEW_ORDERS'])),
    ).rejects.toThrow('You do not have permission to access this resource');
  });

  it('denies every permission when the role itself is deactivated', async () => {
    await grantPermissions(prisma, employeeRoleId, ['VIEW_ORDERS']);
    await prisma.role.update({ where: { id: employeeRoleId }, data: { isActive: false } });

    await expect(
      guard.canActivate(contextFor({ userId: 1, roleId: employeeRoleId }, ['VIEW_ORDERS'])),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ignores permissions that were deactivated', async () => {
    await grantPermissions(prisma, employeeRoleId, ['VIEW_ORDERS']);
    await prisma.permission.update({ where: { code: 'VIEW_ORDERS' }, data: { isActive: false } });

    await expect(
      guard.canActivate(contextFor({ userId: 1, roleId: employeeRoleId }, ['VIEW_ORDERS'])),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('JwtStrategy.validate', () => {
  it('returns the user id, role and active branch scope for an active user', async () => {
    const user = await createUser(prisma, employeeRoleId);
    const branch = await createBranch(prisma);
    await assignBranch(prisma, user.id, branch.id);

    const result = await strategy.validate({ sub: user.id });

    expect(result).toEqual({
      userId: user.id,
      roleId: employeeRoleId,
      role: 'EMPLOYEE',
      branchIds: [branch.id],
    });
  });

  it('excludes branches whose assignment has ended', async () => {
    const user = await createUser(prisma, employeeRoleId);
    const active = await createBranch(prisma);
    const ended = await createBranch(prisma);
    await assignBranch(prisma, user.id, active.id);
    await prisma.userBranch.create({
      data: { userId: user.id, branchId: ended.id, endedAt: new Date() },
    });

    const result = await strategy.validate({ sub: user.id });

    expect(result.branchIds).toEqual([active.id]);
  });

  it('rejects a user whose role was deactivated', async () => {
    const user = await createUser(prisma, employeeRoleId);
    await prisma.role.update({ where: { id: employeeRoleId }, data: { isActive: false } });

    await expect(strategy.validate({ sub: user.id })).rejects.toThrow('Role is deactivated');
  });

  it('rejects a deactivated user', async () => {
    const user = await createUser(prisma, employeeRoleId, { isActive: false });

    await expect(strategy.validate({ sub: user.id })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token whose subject no longer exists', async () => {
    await expect(strategy.validate({ sub: 999999 })).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('UsersService authorization', () => {
  it('denies a CUSTOMER role regardless of the numeric id it was seeded with', async () => {
    const customer = await createUser(prisma, customerRoleId);

    expect(customerRoleId).toBe(3);

    await expect(users.findAllUsers(customer.id, 'CUSTOMER', [])).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('forbids an employee from listing the user directory', async () => {
    const employee = await createUser(prisma, employeeRoleId);

    await expect(
      users.findAllUsers(employee.id, 'EMPLOYEE', []),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('forbids reading another user profile outside the caller branch scope', async () => {
    const manager = await createUser(prisma, ownerRoleId);
    const otherBranch = await createBranch(prisma);
    const target = await createUser(prisma, employeeRoleId);
    await assignBranch(prisma, target.id, otherBranch.id);

    await expect(users.findUserById(target.id, manager.id, 'BRANCH_MANAGER', [])).rejects.toThrow(
      `User with id ${target.id} not found`,
    );
  });

  it('returns the caller profile for the authenticated user', async () => {
    const user = await createUser(prisma, employeeRoleId);

    const profile = await users.findMyProfile(user.id);

    expect(profile.id).toBe(user.id);
    expect(profile.email).toBe(user.email);
    expect(profile.isActive).toBe(true);
  });

  it('throws NotFound for a missing profile id', async () => {
    await expect(users.findMyProfile(424242)).rejects.toThrow('User with id 424242 not found');
  });
});
