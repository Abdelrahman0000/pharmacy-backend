import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { NotificationsService } from '../../src/notifications/notifications.service.js';
import type { ChatService } from '../../src/chat/chat.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { BranchManagersService } from '../../src/staff/branch-managers.service.js';
import { EmployeesService } from '../../src/staff/employees.service.js';
import {
  createClient,
  grantPermissions,
  truncateAll,
} from './support/database.js';
import {
  assignBranch,
  assignJobTitle,
  createBranch,
  createJobTitle,
  createRole,
  createUser,
} from './support/factories.js';

const prisma = createClient();
const notifications = new NotificationsService(
  prisma as unknown as PrismaService,
);
const chat = {
  unassignForEmployee: async () => [],
  revokeStaffAccess: async () => undefined,
} as unknown as ChatService;
const branchManagers = new BranchManagersService(
  prisma as unknown as PrismaService,
  notifications,
  chat,
);
const employees = new EmployeesService(
  prisma as unknown as PrismaService,
  notifications,
  chat,
);

let roles: Record<string, { id: number; name: string }>;
let branchManagerTitleId: number;
let cashierTitleId: number;

beforeEach(async () => {
  await truncateAll(prisma);

  roles = {
    CUSTOMER: await createRole(prisma, 'CUSTOMER'),
    EMPLOYEE: await createRole(prisma, 'EMPLOYEE'),
    BRANCH_MANAGER: await createRole(prisma, 'BRANCH_MANAGER'),
    MULTI_BRANCH_MANAGER: await createRole(prisma, 'MULTI_BRANCH_MANAGER'),
    COMPANY_OWNER: await createRole(prisma, 'COMPANY_OWNER'),
  };

  await grantPermissions(prisma, roles.COMPANY_OWNER.id, [
    'MANAGE_BRANCH_MANAGERS',
    'MANAGE_EMPLOYEES',
  ]);
  await grantPermissions(prisma, roles.BRANCH_MANAGER.id, ['MANAGE_EMPLOYEES']);
  await grantPermissions(prisma, roles.MULTI_BRANCH_MANAGER.id, [
    'MANAGE_BRANCH_MANAGERS',
    'MANAGE_EMPLOYEES',
  ]);

  branchManagerTitleId = (await createJobTitle(prisma, 'BRANCH_MANAGER')).id;
  cashierTitleId = (await createJobTitle(prisma, 'CASHIER')).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function makeUser(
  roleName: string,
  options: {
    isActive?: boolean;
    branchId?: number;
    email?: string;
    isEmailVerified?: boolean;
  } = {},
) {
  const user = await createUser(prisma, roles[roleName].id, {
    isActive: options.isActive ?? true,
    email: options.email,
    isEmailVerified: options.isEmailVerified ?? true,
  });

  if (options.branchId !== undefined) {
    await assignBranch(prisma, user.id, options.branchId);
  }

  return user;
}

function withTransactionBarrier(hook: () => Promise<void>): PrismaService {
  let fired = false;

  return new Proxy(prisma, {
    get(target, property, receiver) {
      if (property === '$transaction') {
        return async (operation: (tx: unknown) => Promise<unknown>) => {
          if (!fired) {
            fired = true;
            await hook();
          }

          return target.$transaction(operation as never);
        };
      }

      const value = Reflect.get(target, property, receiver);

      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as PrismaService;
}

async function waitForUserRowLockWait(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND pid <> pg_backend_pid()
        AND query LIKE '%"User"%'
    `;

    if ((rows[0]?.count ?? 0) > 0) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error('the staff mutation never waited on the actor row lock');
}

async function branchRowLockWaitObserved(timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND pid <> pg_backend_pid()
        AND query LIKE '%"Branch"%'
    `;

    if ((rows[0]?.count ?? 0) > 0) {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  return false;
}

function holdBranchRowAndDeactivate(branchId: number) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });

  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Branch" WHERE id = ${branchId} FOR UPDATE`;
      markLocked();
      await released;
      await tx.branch.update({
        where: { id: branchId },
        data: { isActive: false },
      });
    },
    { timeout: 20_000 },
  );

  return { done, locked, release };
}

async function expectMutationBlockedOnBranchRow<T>(
  pending: Promise<T>,
  holder: ReturnType<typeof holdBranchRowAndDeactivate>,
): Promise<void> {
  const settled = pending.then(
    () => undefined,
    () => undefined,
  );

  try {
    expect(await branchRowLockWaitObserved()).toBe(true);
  } finally {
    holder.release();
    await holder.done;
  }

  await settled;
}

function readStaffState(userId: number) {
  return prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      isActive: true,
      role: { select: { name: true } },
      branches: { select: { id: true, branchId: true, endedAt: true } },
      jobTitles: { select: { id: true, jobTitleId: true, endedAt: true } },
      roleHistory: { select: { id: true } },
    },
  });
}

async function expectUntouchedUser(userId: number, roleName: string) {
  const stored = await readStaffState(userId);

  expect(stored.role.name).toBe(roleName);
  expect(stored.isActive).toBe(true);
  expect(stored.branches).toHaveLength(0);
  expect(stored.jobTitles).toHaveLength(0);
  expect(stored.roleHistory).toHaveLength(0);
  expect(await prisma.notification.count()).toBe(0);

  return stored;
}

function notificationCount(userId: number, type?: string) {
  return prisma.notification.count({
    where: { userId, ...(type ? { type } : {}) },
  });
}

describe('branch manager appointment', () => {
  it('appoints an existing user and records the role change', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    const result = await branchManagers.appoint(owner.id, {
      email: candidate.email,
      branchId: branch.id,
    });

    expect(result.id).toBe(candidate.id);
    expect(result.role).toBe('BRANCH_MANAGER');
    expect(result.branch).toMatchObject({ id: branch.id, name: branch.name });
    expect(result.jobTitle).toMatchObject({
      id: branchManagerTitleId,
      name: 'BRANCH_MANAGER',
      isPrimary: true,
    });
    expect(result).not.toHaveProperty('password');

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { role: { select: { name: true } } },
    });
    expect(stored.role.name).toBe('BRANCH_MANAGER');

    const history = await prisma.userRoleHistory.findMany({
      where: { userId: candidate.id },
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      oldRoleId: roles.CUSTOMER.id,
      newRoleId: roles.BRANCH_MANAGER.id,
      changedById: owner.id,
    });
  });

  it('closes the previous branch and job title assignments instead of deleting them', async () => {
    const oldBranch = await createBranch(prisma);
    const newBranch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('EMPLOYEE', { branchId: oldBranch.id });
    await assignJobTitle(prisma, candidate.id, cashierTitleId);

    await branchManagers.appoint(owner.id, {
      email: candidate.email,
      branchId: newBranch.id,
    });

    const branchAssignments = await prisma.userBranch.findMany({
      where: { userId: candidate.id },
      orderBy: { id: 'asc' },
    });
    expect(branchAssignments).toHaveLength(2);
    expect(branchAssignments[0].endedAt).not.toBeNull();
    expect(branchAssignments[1].endedAt).toBeNull();
    expect(branchAssignments[1].branchId).toBe(newBranch.id);

    const jobTitles = await prisma.userJobTitle.findMany({
      where: { userId: candidate.id },
      orderBy: { id: 'asc' },
    });
    expect(jobTitles).toHaveLength(2);
    expect(jobTitles[0].endedAt).not.toBeNull();
    expect(jobTitles[1].endedAt).toBeNull();
    expect(jobTitles[1].jobTitleId).toBe(branchManagerTitleId);
  });

  it('rejects a branch that already has an active manager', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const first = await makeUser('CUSTOMER');
    const second = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: first.email,
      branchId: branch.id,
    });

    await expect(
      branchManagers.appoint(owner.id, {
        email: second.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not treat a deactivated manager as the active manager', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const first = await makeUser('CUSTOMER');
    const second = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: first.email,
      branchId: branch.id,
    });
    await branchManagers.deactivate(owner.id, first.id);

    const result = await branchManagers.appoint(owner.id, {
      email: second.email,
      branchId: branch.id,
    });

    expect(result.branch).toMatchObject({ id: branch.id });
  });

  it('rejects an appointment of a user who is already a manager of the same branch', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: manager.email,
      branchId: branch.id,
    });

    await expect(
      branchManagers.appoint(owner.id, {
        email: manager.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an unknown user with a pointer to the customer registration flow', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');

    await expect(
      branchManagers.appoint(owner.id, { email: 'missing-account@example.com', branchId: branch.id }),
    ).rejects.toThrow(/auth\/register/i);
  });

  it('finds the account through a normalized email', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER', {
      email: 'Mixed.Case.Candidate@Example.com',
    });

    const result = await branchManagers.appoint(owner.id, {
      email: '  mixed.case.candidate@example.com  ',
      branchId: branch.id,
    });

    expect(result.id).toBe(candidate.id);
    expect(result.email).toBe('Mixed.Case.Candidate@Example.com');
  });

  it('rejects an account whose email is not verified', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER', { isEmailVerified: false });

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        role: { select: { name: true } },
        branches: { select: { id: true } },
      },
    });

    expect(stored.role.name).toBe('CUSTOMER');
    expect(stored.branches).toHaveLength(0);
  });

  it('rejects an inactive user', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER', { isActive: false });

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unknown or inactive branch', async () => {
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');
    const inactiveBranch = await createBranch(prisma, { isActive: false });

    await expect(
      branchManagers.appoint(owner.id, { email: candidate.email, branchId: 999999 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: inactiveBranch.id,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires the BRANCH_MANAGER job title', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await prisma.jobTitle.update({
      where: { id: branchManagerTitleId },
      data: { isActive: false },
    });

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects unknown job titles', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: 999999,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects users holding an elevated role', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const otherOwner = await makeUser('COMPANY_OWNER');
    const multiBranch = await makeUser('MULTI_BRANCH_MANAGER');

    await expect(
      branchManagers.appoint(owner.id, {
        email: otherOwner.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      branchManagers.appoint(owner.id, {
        email: multiBranch.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects the actor assigning themselves', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');

    await expect(
      branchManagers.appoint(owner.id, {
        email: owner.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows only one of two concurrent appointments to the same branch', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const first = await makeUser('CUSTOMER');
    const second = await makeUser('CUSTOMER');

    const results = await Promise.allSettled([
      branchManagers.appoint(owner.id, {
        email: first.email,
        branchId: branch.id,
      }),
      branchManagers.appoint(owner.id, {
        email: second.email,
        branchId: branch.id,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );

    const activeAssignments = await prisma.userBranch.count({
      where: { branchId: branch.id, endedAt: null },
    });
    expect(activeAssignments).toBe(1);
  });
});

describe('branch manager management authorization', () => {
  it.each(['BRANCH_MANAGER', 'EMPLOYEE', 'CUSTOMER'])(
    'rejects a %s acting on branch managers',
    async (roleName) => {
      const branch = await createBranch(prisma);
      const actor = await makeUser(roleName, { branchId: branch.id });
      const candidate = await makeUser('CUSTOMER');

      await expect(
        branchManagers.appoint(actor.id, {
          email: candidate.email,
          branchId: branch.id,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(branchManagers.findAll(actor.id, {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    },
  );

  it('allows multi-branch managers to manage branch managers only in assigned branches', async () => {
    const assignedBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const actor = await makeUser('MULTI_BRANCH_MANAGER', {
      branchId: assignedBranch.id,
    });
    const candidate = await makeUser('CUSTOMER');
    const outsideCandidate = await makeUser('CUSTOMER');

    const appointed = await branchManagers.appoint(actor.id, {
      email: candidate.email,
      branchId: assignedBranch.id,
    });

    expect(appointed.role).toBe('BRANCH_MANAGER');
    await expect(
      branchManagers.appoint(actor.id, {
        email: outsideCandidate.email,
        branchId: otherBranch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const visible = await branchManagers.findAll(actor.id, {});
    expect(visible.map((manager) => manager.id)).toContain(candidate.id);
    expect(visible.map((manager) => manager.id)).not.toContain(outsideCandidate.id);
  });

  it('rejects an inactive actor and an inactive role', async () => {
    const branch = await createBranch(prisma);
    const inactiveOwner = await makeUser('COMPANY_OWNER', { isActive: false });
    const candidate = await makeUser('CUSTOMER');

    await expect(
      branchManagers.appoint(inactiveOwner.id, {
        email: candidate.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const owner = await makeUser('COMPANY_OWNER');
    await prisma.role.update({
      where: { id: roles.COMPANY_OWNER.id },
      data: { isActive: false },
    });

    await expect(
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('branch manager updates and deactivation', () => {
  it('transfers a manager between branches and keeps the history', async () => {
    const from = await createBranch(prisma);
    const to = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: manager.email,
      branchId: from.id,
    });

    const result = await branchManagers.update(owner.id, manager.id, {
      branchId: to.id,
    });

    expect(result.branch).toMatchObject({ id: to.id, name: to.name });

    const assignments = await prisma.userBranch.findMany({
      where: { userId: manager.id },
      orderBy: { id: 'asc' },
    });
    expect(assignments).toHaveLength(2);
    expect(assignments[0].endedAt).not.toBeNull();
    expect(assignments[0].branchId).toBe(from.id);
    expect(assignments[1].endedAt).toBeNull();
    expect(assignments[1].branchId).toBe(to.id);
  });

  it('rejects a transfer onto a branch that already has a manager', async () => {
    const from = await createBranch(prisma);
    const to = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const moving = await makeUser('CUSTOMER');
    const settled = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: moving.email,
      branchId: from.id,
    });
    await branchManagers.appoint(owner.id, {
      email: settled.email,
      branchId: to.id,
    });

    await expect(
      branchManagers.update(owner.id, moving.id, { branchId: to.id }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an email change and keeps the verified address', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('CUSTOMER');
    const other = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: manager.email,
      branchId: branch.id,
    });

    await expect(
      branchManagers.update(owner.id, manager.id, { email: other.email }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      branchManagers.update(owner.id, manager.id, {
        email: 'brand-new-address@example.com',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: manager.id },
      select: { email: true, isEmailVerified: true },
    });

    expect(stored.email).toBe(manager.email);
    expect(stored.isEmailVerified).toBe(true);
  });

  it('rejects duplicate phone updates', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('CUSTOMER');
    const other = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: manager.email,
      branchId: branch.id,
    });

    await expect(
      branchManagers.update(owner.id, manager.id, { phone: other.phone }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('deactivates a manager and closes the active assignments', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: manager.email,
      branchId: branch.id,
    });

    const result = await branchManagers.deactivate(owner.id, manager.id);

    expect(result.isActive).toBe(false);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: manager.id },
      select: {
        isActive: true,
        branches: { select: { endedAt: true } },
        jobTitles: { select: { endedAt: true } },
      },
    });

    expect(stored.isActive).toBe(false);
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0].endedAt).not.toBeNull();
    expect(stored.jobTitles).toHaveLength(1);
    expect(stored.jobTitles[0].endedAt).not.toBeNull();

    await expect(
      branchManagers.deactivate(owner.id, manager.id),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects deactivating the acting user', async () => {
    const owner = await makeUser('COMPANY_OWNER');

    await expect(
      branchManagers.deactivate(owner.id, owner.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('employee management', () => {
  it('lets a branch manager create an employee in their own branch', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    const result = await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    expect(result.role).toBe('EMPLOYEE');
    expect(result.branch).toMatchObject({ id: branch.id, isOnDuty: true });
    expect(result.jobTitle).toMatchObject({ id: cashierTitleId });

    const history = await prisma.userRoleHistory.findMany({
      where: { userId: candidate.id },
    });
    expect(history[0]).toMatchObject({
      oldRoleId: roles.CUSTOMER.id,
      newRoleId: roles.EMPLOYEE.id,
      changedById: manager.id,
    });
  });

  it('rejects an employee in another branch', async () => {
    const ownBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: ownBranch.id });
    const candidate = await makeUser('CUSTOMER');

    await expect(
      employees.create(manager.id, {
        email: candidate.email,
        branchId: otherBranch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects employee reads outside the branch scope', async () => {
    const ownBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: ownBranch.id });
    const foreign = await makeUser('EMPLOYEE', { branchId: otherBranch.id });

    await expect(
      employees.findOne(manager.id, foreign.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      employees.findAll(manager.id, { branchId: otherBranch.id }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const own = await employees.findAll(manager.id, {});
    expect(own).toHaveLength(0);
  });

  it('rejects an employee whose email is not verified', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER', { isEmailVerified: false });

    await expect(
      employees.create(manager.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects employee management by employees and customers', async () => {
    const branch = await createBranch(prisma);
    const candidate = await makeUser('CUSTOMER');

    for (const roleName of ['EMPLOYEE', 'CUSTOMER']) {
      const actor = await makeUser(roleName, { branchId: branch.id });

      await expect(
        employees.create(actor.id, {
          email: candidate.email,
          branchId: branch.id,
          jobTitleId: cashierTitleId,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('rejects employees even when the management permission is granted', async () => {
    const branch = await createBranch(prisma);
    await grantPermissions(prisma, roles.EMPLOYEE.id, ['MANAGE_EMPLOYEES']);

    const employee = await makeUser('EMPLOYEE', { branchId: branch.id });

    await expect(employees.findAll(employee.id, {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows multi-branch managers to manage employees only in assigned branches', async () => {
    const assignedBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const actor = await makeUser('MULTI_BRANCH_MANAGER', {
      branchId: assignedBranch.id,
    });
    const candidate = await makeUser('CUSTOMER');
    const outsideCandidate = await makeUser('CUSTOMER');

    const created = await employees.create(actor.id, {
      email: candidate.email,
      branchId: assignedBranch.id,
      jobTitleId: cashierTitleId,
    });

    expect(created.id).toBe(candidate.id);
    await expect(
      employees.create(actor.id, {
        email: outsideCandidate.email,
        branchId: otherBranch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const visible = await employees.findAll(actor.id, {});
    expect(visible.map((employee) => employee.id)).toContain(candidate.id);
    expect(visible.map((employee) => employee.id)).not.toContain(outsideCandidate.id);
  });

  it('rejects a branch manager managing their own account', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });

    await expect(
      employees.create(manager.id, {
        email: manager.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      employees.update(manager.id, manager.id, { name: 'Renamed' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      employees.deactivate(manager.id, manager.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects the BRANCH_MANAGER job title for an employee', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    await expect(
      employees.create(manager.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: branchManagerTitleId,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects inactive job titles and unknown employees', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    await expect(
      employees.create(manager.id, {
        email: 'missing-account@example.com',
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await prisma.jobTitle.update({
      where: { id: cashierTitleId },
      data: { isActive: false },
    });

    await expect(
      employees.create(manager.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects assigning a branch manager as an employee', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const anotherManager = await makeUser('CUSTOMER');

    await branchManagers.appoint(
      (await makeUser('COMPANY_OWNER')).id,
      { email: anotherManager.email, branchId: (await createBranch(prisma)).id },
    );

    await expect(
      employees.create(manager.id, {
        email: anotherManager.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('changes the job title and keeps the previous assignment', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');
    const otherTitle = await createJobTitle(prisma, 'CASHIER_ASSISTANT');

    await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    const result = await employees.update(manager.id, candidate.id, {
      jobTitleId: otherTitle.id,
    });

    expect(result.jobTitle).toMatchObject({ id: otherTitle.id });

    const titles = await prisma.userJobTitle.findMany({
      where: { userId: candidate.id },
      orderBy: { id: 'asc' },
    });
    expect(titles).toHaveLength(2);
    expect(titles[0].endedAt).not.toBeNull();
    expect(titles[1].endedAt).toBeNull();
    expect(titles[1].jobTitleId).toBe(otherTitle.id);
  });

  it('transfers an employee between branches of the same manager', async () => {
    const firstBranch = await createBranch(prisma);
    const secondBranch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', {
      branchId: firstBranch.id,
    });
    await assignBranch(prisma, manager.id, secondBranch.id);

    const candidate = await makeUser('CUSTOMER');
    await employees.create(manager.id, {
      email: candidate.email,
      branchId: firstBranch.id,
      jobTitleId: cashierTitleId,
    });

    const result = await employees.update(manager.id, candidate.id, {
      branchId: secondBranch.id,
    });

    expect(result.branch).toMatchObject({ id: secondBranch.id });

    const assignments = await prisma.userBranch.findMany({
      where: { userId: candidate.id },
      orderBy: { id: 'asc' },
    });
    expect(assignments).toHaveLength(2);
    expect(assignments[0].endedAt).not.toBeNull();
    expect(assignments[1].endedAt).toBeNull();
  });

  it('deactivates an employee without deleting history', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    const result = await employees.deactivate(manager.id, candidate.id);
    expect(result.isActive).toBe(false);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        isActive: true,
        branches: { select: { endedAt: true } },
        jobTitles: { select: { endedAt: true } },
      },
    });

    expect(stored.isActive).toBe(false);
    expect(stored.branches[0].endedAt).not.toBeNull();
    expect(stored.jobTitles[0].endedAt).not.toBeNull();

    await expect(
      employees.deactivate(manager.id, candidate.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects duplicate employee assignments and duplicate contact details', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');
    const other = await makeUser('CUSTOMER');

    await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    await expect(
      employees.create(manager.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      employees.update(manager.id, candidate.id, { email: other.email }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { email: true, isEmailVerified: true },
    });

    expect(stored.email).toBe(candidate.email);
    expect(stored.isEmailVerified).toBe(true);
  });

  it('leaves no partial state and no notification when a later step fails', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    const notificationsBefore = await prisma.notification.count();

    await expect(
      employees.update(manager.id, candidate.id, {
        name: 'Renamed Employee',
        jobTitleId: 999999,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { name: true },
    });

    expect(stored.name).toBe(candidate.name);
    expect(await prisma.notification.count()).toBe(notificationsBefore);
  });
});

describe('concurrent staff assignments', () => {
  it('keeps one active assignment when the same person is appointed to two branches at once', async () => {
    const firstBranch = await createBranch(prisma);
    const secondBranch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', {
      branchId: firstBranch.id,
    });
    await assignBranch(prisma, manager.id, secondBranch.id);
    const candidate = await makeUser('CUSTOMER');

    const results = await Promise.allSettled([
      employees.create(manager.id, {
        email: candidate.email,
        branchId: firstBranch.id,
        jobTitleId: cashierTitleId,
      }),
      employees.create(manager.id, {
        email: candidate.email,
        branchId: secondBranch.id,
        jobTitleId: cashierTitleId,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        role: { select: { name: true } },
        branches: { where: { endedAt: null }, select: { id: true } },
        jobTitles: { where: { endedAt: null }, select: { id: true } },
        roleHistory: { select: { id: true } },
      },
    });

    expect(stored.role.name).toBe('EMPLOYEE');
    expect(stored.branches).toHaveLength(1);
    expect(stored.jobTitles).toHaveLength(1);
    expect(stored.roleHistory).toHaveLength(1);
  });

  it('keeps one appointment when the same person is made manager of two branches at once', async () => {
    const firstBranch = await createBranch(prisma);
    const secondBranch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    const results = await Promise.allSettled([
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: firstBranch.id,
      }),
      branchManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: secondBranch.id,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        role: { select: { name: true } },
        branches: { where: { endedAt: null }, select: { id: true } },
        roleHistory: { select: { id: true } },
      },
    });

    expect(stored.role.name).toBe('BRANCH_MANAGER');
    expect(stored.branches).toHaveLength(1);
    expect(stored.roleHistory).toHaveLength(1);
  });

  it('keeps one active manager when two people are appointed to one branch at once', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const first = await makeUser('CUSTOMER');
    const second = await makeUser('CUSTOMER');

    const results = await Promise.allSettled([
      branchManagers.appoint(owner.id, {
        email: first.email,
        branchId: branch.id,
      }),
      branchManagers.appoint(owner.id, {
        email: second.email,
        branchId: branch.id,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);

    const activeAssignments = await prisma.userBranch.count({
      where: { branchId: branch.id, endedAt: null },
    });
    expect(activeAssignments).toBe(1);
  });

  it('leaves no trace when the transaction fails after the assignment writes', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    await prisma.$executeRawUnsafe(
      `ALTER TABLE "Notification" ADD CONSTRAINT "staff_notification_block" CHECK ("type" <> 'BRANCH_MANAGER_APPOINTED')`,
    );

    try {
      await expect(
        branchManagers.appoint(owner.id, {
          email: candidate.email,
          branchId: branch.id,
        }),
      ).rejects.toBeTruthy();
    } finally {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "Notification" DROP CONSTRAINT IF EXISTS "staff_notification_block"`,
      );
    }

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        role: { select: { name: true } },
        branches: { select: { id: true } },
        jobTitles: { select: { id: true } },
        roleHistory: { select: { id: true } },
      },
    });

    expect(stored.role.name).toBe('CUSTOMER');
    expect(stored.branches).toHaveLength(0);
    expect(stored.jobTitles).toHaveLength(0);
    expect(stored.roleHistory).toHaveLength(0);
    expect(await prisma.notification.count()).toBe(0);
  });
});

describe('staff notifications', () => {
  it('notifies the owner, the branch management and the appointee once', async () => {
    const appointmentBranch = await createBranch(prisma);
    const unrelatedBranch = await createBranch(prisma);
    const actor = await makeUser('COMPANY_OWNER');
    const observer = await makeUser('COMPANY_OWNER');
    const unrelated = await makeUser('BRANCH_MANAGER', {
      branchId: unrelatedBranch.id,
    });
    const multiBranch = await makeUser('MULTI_BRANCH_MANAGER', {
      branchId: appointmentBranch.id,
    });
    const candidate = await makeUser('CUSTOMER');

    await branchManagers.appoint(actor.id, {
      email: candidate.email,
      branchId: appointmentBranch.id,
    });

    expect(await notificationCount(actor.id)).toBe(0);
    expect(await notificationCount(observer.id)).toBe(1);
    expect(await notificationCount(multiBranch.id)).toBe(1);
    expect(await notificationCount(unrelated.id)).toBe(0);
    expect(await notificationCount(candidate.id)).toBe(1);

    const appointeeNote = await prisma.notification.findFirstOrThrow({
      where: { userId: candidate.id },
    });
    expect(appointeeNote.type).toBe('BRANCH_MANAGER_APPOINTED');
    expect(appointeeNote.body).toContain(appointmentBranch.name);
  });

  it('notifies the employee branch management on appointment', async () => {
    const branch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const unrelated = await makeUser('BRANCH_MANAGER', {
      branchId: otherBranch.id,
    });
    const candidate = await makeUser('CUSTOMER');

    await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    expect(await notificationCount(manager.id)).toBe(0);
    expect(await notificationCount(owner.id)).toBe(1);
    expect(await notificationCount(unrelated.id)).toBe(0);
    expect(await notificationCount(candidate.id)).toBe(1);
  });

  it('notifies both branches on a transfer without duplicates', async () => {
    const from = await createBranch(prisma);
    const to = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const observer = await makeUser('COMPANY_OWNER');
    const fromManager = await makeUser('BRANCH_MANAGER', { branchId: from.id });
    const toManager = await makeUser('BRANCH_MANAGER', { branchId: to.id });
    const multiBranch = await makeUser('MULTI_BRANCH_MANAGER', {
      branchId: from.id,
    });
    await assignBranch(prisma, multiBranch.id, to.id);
    const employee = await makeUser('CUSTOMER');

    await employees.create(fromManager.id, {
      email: employee.email,
      branchId: from.id,
      jobTitleId: cashierTitleId,
    });

    await employees.update(owner.id, employee.id, { branchId: to.id });

    expect(await notificationCount(observer.id)).toBe(2);
    expect(await notificationCount(toManager.id)).toBe(1);
    expect(await notificationCount(fromManager.id)).toBe(1);
    expect(await notificationCount(multiBranch.id)).toBe(2);
    expect(await notificationCount(owner.id)).toBe(1);

    const transferNotes = await prisma.notification.findMany({
      where: { type: 'EMPLOYEE_BRANCH_CHANGED' },
    });
    expect(transferNotes).toHaveLength(5);
  });

  it('does not put personal or secret data into staff notifications', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    await branchManagers.appoint(owner.id, {
      email: candidate.email,
      branchId: branch.id,
    });

    const notes = await prisma.notification.findMany();

    for (const note of notes) {
      expect(note.body).not.toContain(candidate.email);
      expect(note.body).not.toContain(candidate.phone);
      expect(note.body).not.toContain('$argon2');
      expect(note.body).not.toContain('password');
    }
  });
});

describe('staff actor authorization races', () => {
  it('rejects an appointment when the actor is deactivated after authorization', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    const racingEmployees = new EmployeesService(
      withTransactionBarrier(async () => {
        await prisma.user.update({
          where: { id: manager.id },
          data: { isActive: false },
        });
      }),
      notifications,
    );

    await expect(
      racingEmployees.create(manager.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('rejects an appointment when the actor loses the management role', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    const racingEmployees = new EmployeesService(
      withTransactionBarrier(async () => {
        await prisma.user.update({
          where: { id: manager.id },
          data: { roleId: roles.CUSTOMER.id },
        });
      }),
      notifications,
    );

    await expect(
      racingEmployees.create(manager.id, {
        email: candidate.email,
        branchId: branch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('rejects an appointment when the actor is transferred out of the branch', async () => {
    const ownBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: ownBranch.id });
    const candidate = await makeUser('CUSTOMER');

    const racingEmployees = new EmployeesService(
      withTransactionBarrier(async () => {
        await prisma.$transaction(async (tx) => {
          await tx.userBranch.updateMany({
            where: { userId: manager.id, endedAt: null },
            data: { endedAt: new Date() },
          });
          await tx.userBranch.create({
            data: { userId: manager.id, branchId: otherBranch.id },
          });
        });
      }),
      notifications,
    );

    await expect(
      racingEmployees.create(manager.id, {
        email: candidate.email,
        branchId: ownBranch.id,
        jobTitleId: cashierTitleId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('rejects an employee update when the actor is deactivated after authorization', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const employee = await makeUser('EMPLOYEE', { branchId: branch.id });
    await assignJobTitle(prisma, employee.id, cashierTitleId);

    const racingEmployees = new EmployeesService(
      withTransactionBarrier(async () => {
        await prisma.user.update({
          where: { id: manager.id },
          data: { isActive: false },
        });
      }),
      notifications,
    );

    await expect(
      racingEmployees.update(manager.id, employee.id, { name: 'Renamed Employee' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const stored = await readStaffState(employee.id);
    expect(stored.role.name).toBe('EMPLOYEE');
    expect(stored.branches).toHaveLength(1);
    expect(stored.jobTitles).toHaveLength(1);
    expect(await prisma.notification.count()).toBe(0);
  });

  it('rejects an employee deactivation when the actor is transferred out of the branch', async () => {
    const ownBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: ownBranch.id });
    const employee = await makeUser('EMPLOYEE', { branchId: ownBranch.id });
    await assignJobTitle(prisma, employee.id, cashierTitleId);

    const racingEmployees = new EmployeesService(
      withTransactionBarrier(async () => {
        await prisma.$transaction(async (tx) => {
          await tx.userBranch.updateMany({
            where: { userId: manager.id, endedAt: null },
            data: { endedAt: new Date() },
          });
          await tx.userBranch.create({
            data: { userId: manager.id, branchId: otherBranch.id },
          });
        });
      }),
      notifications,
    );

    await expect(
      racingEmployees.deactivate(manager.id, employee.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    const stored = await readStaffState(employee.id);
    expect(stored.isActive).toBe(true);
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0]?.endedAt).toBeNull();
    expect(await prisma.notification.count()).toBe(0);
  });

  it('rejects a branch manager appointment when the owner is demoted after authorization', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    const racingManagers = new BranchManagersService(
      withTransactionBarrier(async () => {
        await prisma.user.update({
          where: { id: owner.id },
          data: { roleId: roles.BRANCH_MANAGER.id },
        });
      }),
      notifications,
    );

    await expect(
      racingManagers.appoint(owner.id, {
        email: candidate.email,
        branchId: branch.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('rejects a branch manager deactivation when the owner is deactivated after authorization', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    await assignJobTitle(prisma, manager.id, branchManagerTitleId);

    const racingManagers = new BranchManagersService(
      withTransactionBarrier(async () => {
        await prisma.user.update({
          where: { id: owner.id },
          data: { isActive: false },
        });
      }),
      notifications,
    );

    await expect(
      racingManagers.deactivate(owner.id, manager.id),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const stored = await readStaffState(manager.id);
    expect(stored.isActive).toBe(true);
    expect(stored.role.name).toBe('BRANCH_MANAGER');
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0]?.endedAt).toBeNull();
    expect(await prisma.notification.count()).toBe(0);
  });

  it('holds the actor row lock so a concurrent demotion is observed', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    let releaseHolder = () => {};
    const holderReleased = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let markHolderLocked = () => {};
    const holderLocked = new Promise<void>((resolve) => {
      markHolderLocked = resolve;
    });

    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${manager.id} FOR UPDATE`;
        markHolderLocked();
        await holderReleased;
        await tx.user.update({
          where: { id: manager.id },
          data: { roleId: roles.CUSTOMER.id },
        });
      },
      { timeout: 20_000 },
    );

    await holderLocked;

    const pending = employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    await waitForUserRowLockWait();

    releaseHolder();
    await holder;

    await expect(pending).rejects.toBeInstanceOf(ForbiddenException);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('lets a valid branch manager manage employees in the current branch', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    const created = await employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    expect(created.id).toBe(candidate.id);

    const stored = await readStaffState(candidate.id);
    expect(stored.role.name).toBe('EMPLOYEE');
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0]?.branchId).toBe(branch.id);
    expect(stored.jobTitles).toHaveLength(1);
    expect(stored.roleHistory).toHaveLength(1);
  });

  it('lets a company owner manage staff across branches', async () => {
    const firstBranch = await createBranch(prisma);
    const secondBranch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const employeeCandidate = await makeUser('CUSTOMER');
    const managerCandidate = await makeUser('CUSTOMER');

    const employee = await employees.create(owner.id, {
      email: employeeCandidate.email,
      branchId: firstBranch.id,
      jobTitleId: cashierTitleId,
    });

    const manager = await branchManagers.appoint(owner.id, {
      email: managerCandidate.email,
      branchId: secondBranch.id,
    });

    expect(employee.id).toBe(employeeCandidate.id);
    expect(manager.id).toBe(managerCandidate.id);

    const employeeState = await readStaffState(employeeCandidate.id);
    expect(employeeState.role.name).toBe('EMPLOYEE');
    expect(employeeState.branches[0]?.branchId).toBe(firstBranch.id);

    const managerState = await readStaffState(managerCandidate.id);
    expect(managerState.role.name).toBe('BRANCH_MANAGER');
    expect(managerState.branches[0]?.branchId).toBe(secondBranch.id);
  });
});

describe('branch deactivation races', () => {
  it('rejects an employee profile update when the actor branch is deactivated concurrently', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const employee = await makeUser('EMPLOYEE', { branchId: branch.id });
    await assignJobTitle(prisma, employee.id, cashierTitleId);
    const originalName = employee.name;

    const holder = holdBranchRowAndDeactivate(branch.id);
    await holder.locked;

    const pending = employees.update(manager.id, employee.id, {
      name: 'Renamed After Deactivation',
    });

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(NotFoundException);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: employee.id },
      select: { name: true, isActive: true },
    });
    expect(stored.name).toBe(originalName);
    expect(stored.isActive).toBe(true);
    expect(await prisma.notification.count()).toBe(0);
  });

  it('rejects an employee deactivation when the actor branch is deactivated concurrently', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const employee = await makeUser('EMPLOYEE', { branchId: branch.id });
    await assignJobTitle(prisma, employee.id, cashierTitleId);

    const holder = holdBranchRowAndDeactivate(branch.id);
    await holder.locked;

    const pending = employees.deactivate(manager.id, employee.id);

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(NotFoundException);

    const stored = await readStaffState(employee.id);
    expect(stored.isActive).toBe(true);
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0]?.endedAt).toBeNull();
    expect(stored.jobTitles).toHaveLength(1);
    expect(stored.jobTitles[0]?.endedAt).toBeNull();
    expect(await prisma.notification.count()).toBe(0);
  });

  it('rejects an employee appointment when the actor branch is deactivated concurrently', async () => {
    const branch = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: branch.id });
    const candidate = await makeUser('CUSTOMER');

    const holder = holdBranchRowAndDeactivate(branch.id);
    await holder.locked;

    const pending = employees.create(manager.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(BadRequestException);
    await expect(pending).rejects.toThrow(/is not active/);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('rejects an employee appointment when the destination branch is deactivated concurrently', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    const holder = holdBranchRowAndDeactivate(branch.id);
    await holder.locked;

    const pending = employees.create(owner.id, {
      email: candidate.email,
      branchId: branch.id,
      jobTitleId: cashierTitleId,
    });

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(BadRequestException);
    await expect(pending).rejects.toThrow(/is not active/);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });

  it('rejects an owner transfer when the destination branch is deactivated concurrently', async () => {
    const origin = await createBranch(prisma);
    const destination = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const employee = await makeUser('EMPLOYEE', { branchId: origin.id });
    await assignJobTitle(prisma, employee.id, cashierTitleId);

    const holder = holdBranchRowAndDeactivate(destination.id);
    await holder.locked;

    const pending = employees.update(owner.id, employee.id, {
      branchId: destination.id,
    });

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(BadRequestException);
    await expect(pending).rejects.toThrow(/is not active/);

    const stored = await readStaffState(employee.id);
    expect(stored.isActive).toBe(true);
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0]?.branchId).toBe(origin.id);
    expect(stored.branches[0]?.endedAt).toBeNull();
    expect(await prisma.notification.count()).toBe(0);
  });

  it('rejects a manager transfer into a branch that is deactivated concurrently', async () => {
    const ownBranch = await createBranch(prisma);
    const destination = await createBranch(prisma);
    const manager = await makeUser('BRANCH_MANAGER', { branchId: ownBranch.id });
    await assignBranch(prisma, manager.id, destination.id);
    const employee = await makeUser('EMPLOYEE', { branchId: ownBranch.id });
    await assignJobTitle(prisma, employee.id, cashierTitleId);

    const holder = holdBranchRowAndDeactivate(destination.id);
    await holder.locked;

    const pending = employees.update(manager.id, employee.id, {
      branchId: destination.id,
    });

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(ForbiddenException);
    await expect(pending).rejects.toThrow(
      /You can only manage employees of your own branch/,
    );

    const stored = await readStaffState(employee.id);
    expect(stored.isActive).toBe(true);
    expect(stored.branches).toHaveLength(1);
    expect(stored.branches[0]?.branchId).toBe(ownBranch.id);
    expect(stored.branches[0]?.endedAt).toBeNull();
    expect(await prisma.notification.count()).toBe(0);
  });

  it('rejects a branch manager appointment when the branch is deactivated concurrently', async () => {
    const branch = await createBranch(prisma);
    const owner = await makeUser('COMPANY_OWNER');
    const candidate = await makeUser('CUSTOMER');

    const holder = holdBranchRowAndDeactivate(branch.id);
    await holder.locked;

    const pending = branchManagers.appoint(owner.id, {
      email: candidate.email,
      branchId: branch.id,
    });

    await expectMutationBlockedOnBranchRow(pending, holder);

    await expect(pending).rejects.toBeInstanceOf(BadRequestException);
    await expect(pending).rejects.toThrow(/is not active/);

    await expectUntouchedUser(candidate.id, 'CUSTOMER');
  });
});
