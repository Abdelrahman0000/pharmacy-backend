import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer, createTestUser } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import { PERMISSIONS, seedBranch, seedStaff } from './support/fixtures.js';
import { httpFor } from './support/orders.js';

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

async function seedOwner() {
  return seedStaff(prisma, 'COMPANY_OWNER', {
    permissions: [
      PERMISSIONS.MANAGE_BRANCH_MANAGERS,
      PERMISSIONS.MANAGE_EMPLOYEES,
    ],
  });
}

async function seedBranchManager() {
  return seedStaff(prisma, 'BRANCH_MANAGER', {
    permissions: [PERMISSIONS.MANAGE_EMPLOYEES],
  });
}

async function seedJobTitle(name: string, isActive = true) {
  const jobTitle = await prisma.jobTitle.create({
    data: { name, isActive },
    select: { id: true },
  });

  return jobTitle.id;
}

describe('E2E staff management: authentication and permissions', () => {
  const protectedRoutes: [string, string][] = [
    ['get', '/branch-managers'],
    ['post', '/branch-managers'],
    ['get', '/employees'],
    ['post', '/employees'],
  ];

  it.each(protectedRoutes)(
    'rejects unauthenticated %s %s',
    async (method, path) => {
      const response =
        method === 'get'
          ? await http.get(path)
          : await http.post(path).send({});

      expect(response.status).toBe(401);
    },
  );

  it('denies a branch manager the branch manager surface', async () => {
    const manager = await seedBranchManager();
    const branch = await seedBranch(prisma);
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    const response = await http
      .post('/branch-managers')
      .set(bearer(manager.token))
      .send({ email: candidate.email, branchId: branch.branchId });

    expect(response.status).toBe(403);
  });

  it('denies an employee the employee surface', async () => {
    const employee = await seedStaff(prisma, 'EMPLOYEE');

    const response = await http
      .get('/employees')
      .set(bearer(employee.token));

    expect(response.status).toBe(403);
  });

  it('denies a customer the employee surface', async () => {
    const customer = await createTestUser(prisma, 'CUSTOMER');

    const response = await http
      .get('/employees')
      .set(bearer(customer.token));

    expect(response.status).toBe(403);
  });

  it('rejects an inactive user even with a valid token', async () => {
    const owner = await seedStaff(prisma, 'COMPANY_OWNER', {
      permissions: [PERMISSIONS.MANAGE_BRANCH_MANAGERS],
      isActive: false,
    });

    const response = await http
      .get('/branch-managers')
      .set(bearer(owner.token));

    expect(response.status).toBe(401);
  });
});

describe('E2E staff management: branch managers', () => {
  it('appoints a branch manager, lists and reads the assignment', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    const jobTitleId = await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    const created = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: candidate.email, branchId: branch.branchId, jobTitleId });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      id: candidate.id,
      role: 'BRANCH_MANAGER',
      branch: { id: branch.branchId, name: branch.branchName },
    });
    expect(created.body).not.toHaveProperty('password');
    expect(created.body).not.toHaveProperty('passwordHash');

    const found = await http
      .get(`/branch-managers/${candidate.id}`)
      .set(bearer(owner.token));

    expect(found.status).toBe(200);
    expect(found.body.id).toBe(candidate.id);

    const list = await http
      .get('/branch-managers')
      .set(bearer(owner.token));

    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(candidate.id);

    const filtered = await http
      .get('/branch-managers')
      .query({ branchId: branch.branchId })
      .set(bearer(owner.token));

    expect(filtered.status).toBe(200);
    expect(filtered.body).toHaveLength(1);

    const empty = await http
      .get('/branch-managers')
      .query({ branchId: (await seedBranch(prisma)).branchId })
      .set(bearer(owner.token));

    expect(empty.status).toBe(200);
    expect(empty.body).toHaveLength(0);

    const notifications = await prisma.notification.findMany({
      where: { userId: candidate.id },
    });

    expect(notifications).toHaveLength(1);
    expect(notifications[0].type).toBe('BRANCH_MANAGER_APPOINTED');
  });

  it('appoints through a normalized email and rejects an unverified account', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER', {
      email: `Mixed.Case.${Date.now()}@Example.com`,
      isEmailVerified: false,
    });

    const unverified = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({
        email: candidate.email.toUpperCase(),
        branchId: branch.branchId,
      });

    expect(unverified.status).toBe(409);

    await prisma.user.update({
      where: { id: candidate.id },
      data: { isEmailVerified: true },
    });

    const normalized = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({
        email: `  ${candidate.email.toUpperCase()}  `,
        branchId: branch.branchId,
      });

    expect(normalized.status).toBe(201);
    expect(normalized.body.id).toBe(candidate.id);
    expect(normalized.body.email).toBe(candidate.email);
  });

  it('rejects a userId field, a missing email and a malformed email', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    const withUserId = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ userId: candidate.id, branchId: branch.branchId });

    expect(withUserId.status).toBe(400);

    const missingEmail = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ branchId: branch.branchId });

    expect(missingEmail.status).toBe(400);

    const malformed = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: 'not-an-email', branchId: branch.branchId });

    expect(malformed.status).toBe(400);

    const unknownEmail = await http
      .post('/employees')
      .set(bearer(owner.token))
      .send({
        email: 'nobody-here@example.com',
        branchId: branch.branchId,
        jobTitleId: await seedJobTitle('CASHIER'),
      });

    expect(unknownEmail.status).toBe(404);
  });

  it('returns 404 for an unknown user and 409 for a duplicate manager', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    await seedJobTitle('BRANCH_MANAGER');
    const first = await createTestUser(prisma, 'CUSTOMER');
    const second = await createTestUser(prisma, 'CUSTOMER');

    const unknown = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: 'missing-account@example.com', branchId: branch.branchId });

    expect(unknown.status).toBe(404);

    await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: first.email, branchId: branch.branchId })
      .expect(201);

    const duplicate = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: second.email, branchId: branch.branchId });

    expect(duplicate.status).toBe(409);
  });

  it('rejects invalid payloads and path parameters', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);

    const missingUser = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ branchId: branch.branchId });

    expect(missingUser.status).toBe(400);

    const extraField = await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({
        email: 'someone@example.com',
        branchId: branch.branchId,
        role: 'COMPANY_OWNER',
      });

    expect(extraField.status).toBe(400);

    const invalidParam = await http
      .get('/branch-managers/not-a-number')
      .set(bearer(owner.token));

    expect(invalidParam.status).toBe(400);

    const notFound = await http
      .get('/branch-managers/999999')
      .set(bearer(owner.token));

    expect(notFound.status).toBe(404);
  });

  it('transfers a manager and deactivates the assignment', async () => {
    const owner = await seedOwner();
    const from = await seedBranch(prisma);
    const to = await seedBranch(prisma);
    await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: candidate.email, branchId: from.branchId })
      .expect(201);

    const transferred = await http
      .patch(`/branch-managers/${candidate.id}`)
      .set(bearer(owner.token))
      .send({ branchId: to.branchId });

    expect(transferred.status).toBe(200);
    expect(transferred.body.branch.id).toBe(to.branchId);

    const deactivated = await http
      .delete(`/branch-managers/${candidate.id}`)
      .set(bearer(owner.token));

    expect(deactivated.status).toBe(200);
    expect(deactivated.body.isActive).toBe(false);

    const repeated = await http
      .delete(`/branch-managers/${candidate.id}`)
      .set(bearer(owner.token));

    expect(repeated.status).toBe(409);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        isActive: true,
        branches: { select: { endedAt: true } },
      },
    });

    expect(stored.isActive).toBe(false);
    expect(stored.branches).toHaveLength(2);
    expect(stored.branches.every((assignment) => assignment.endedAt !== null)).toBe(
      true,
    );
  });

  it('rejects an email change on a manager and keeps the stored address', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: candidate.email, branchId: branch.branchId })
      .expect(201);

    const response = await http
      .patch(`/branch-managers/${candidate.id}`)
      .set(bearer(owner.token))
      .send({ email: 'another-address@example.com' });

    expect(response.status).toBe(400);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { email: true, isEmailVerified: true },
    });

    expect(stored.email).toBe(candidate.email);
    expect(stored.isEmailVerified).toBe(true);
  });

  it('rejects a password field on update instead of applying it', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    await http
      .post('/branch-managers')
      .set(bearer(owner.token))
      .send({ email: candidate.email, branchId: branch.branchId })
      .expect(201);

    const response = await http
      .patch(`/branch-managers/${candidate.id}`)
      .set(bearer(owner.token))
      .send({ password: 'plaintext-secret' });

    expect(response.status).toBe(400);
  });
});

describe('E2E staff management: employees', () => {
  it('lets a branch manager manage employees of their own branch only', async () => {
    const manager = await seedBranchManager();
    const otherBranch = await seedBranch(prisma);
    const jobTitleId = await seedJobTitle('CASHIER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');
    const foreign = await createTestUser(prisma, 'EMPLOYEE');

    const created = await http
      .post('/employees')
      .set(bearer(manager.token))
      .send({
        email: candidate.email,
        branchId: manager.branchId,
        jobTitleId,
      });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      id: candidate.id,
      role: 'EMPLOYEE',
      branch: { id: manager.branchId },
    });
    expect(created.body).not.toHaveProperty('password');

    const list = await http.get('/employees').set(bearer(manager.token));
    expect(list.status).toBe(200);
    expect(list.body.map((item: { id: number }) => item.id)).toEqual([
      candidate.id,
    ]);

    const read = await http
      .get(`/employees/${candidate.id}`)
      .set(bearer(manager.token));
    expect(read.status).toBe(200);

    const foreignAssignment = await prisma.userBranch.create({
      data: { userId: foreign.id, branchId: otherBranch.branchId },
    });

    expect(foreignAssignment.id).toBeGreaterThan(0);

    const outOfScope = await http
      .get(`/employees/${foreign.id}`)
      .set(bearer(manager.token));

    expect(outOfScope.status).toBe(404);

    const crossBranch = await http
      .post('/employees')
      .set(bearer(manager.token))
      .send({
        email: foreign.email,
        branchId: otherBranch.branchId,
        jobTitleId,
      });

    expect(crossBranch.status).toBe(403);
  });

  it('rejects the branch manager job title and unknown fields', async () => {
    const manager = await seedBranchManager();
    const managerTitleId = await seedJobTitle('BRANCH_MANAGER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    const wrongTitle = await http
      .post('/employees')
      .set(bearer(manager.token))
      .send({
        email: candidate.email,
        branchId: manager.branchId,
        jobTitleId: managerTitleId,
      });

    expect(wrongTitle.status).toBe(400);

    const extraField = await http
      .post('/employees')
      .set(bearer(manager.token))
      .send({
        email: candidate.email,
        branchId: manager.branchId,
        jobTitleId: managerTitleId,
        roleId: 1,
      });

    expect(extraField.status).toBe(400);
  });

  it('rejects an email change on an employee and keeps the stored address', async () => {
    const manager = await seedBranchManager();
    const jobTitleId = await seedJobTitle('CASHIER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    await http
      .post('/employees')
      .set(bearer(manager.token))
      .send({
        email: candidate.email,
        branchId: manager.branchId,
        jobTitleId,
      })
      .expect(201);

    const response = await http
      .patch(`/employees/${candidate.id}`)
      .set(bearer(manager.token))
      .send({ email: 'another-address@example.com' });

    expect(response.status).toBe(400);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { email: true, isEmailVerified: true },
    });

    expect(stored.email).toBe(candidate.email);
    expect(stored.isEmailVerified).toBe(true);
  });

  it('updates, transfers and deactivates an employee', async () => {
    const owner = await seedOwner();
    const branch = await seedBranch(prisma);
    const otherBranch = await seedBranch(prisma);
    const jobTitleId = await seedJobTitle('CASHIER');
    const candidate = await createTestUser(prisma, 'CUSTOMER');

    await http
      .post('/employees')
      .set(bearer(owner.token))
      .send({ email: candidate.email, branchId: branch.branchId, jobTitleId })
      .expect(201);

    const renamed = await http
      .patch(`/employees/${candidate.id}`)
      .set(bearer(owner.token))
      .send({ name: 'Renamed Employee' });

    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Renamed Employee');

    const moved = await http
      .patch(`/employees/${candidate.id}`)
      .set(bearer(owner.token))
      .send({ branchId: otherBranch.branchId, isOnDuty: false });

    expect(moved.status).toBe(200);
    expect(moved.body.branch).toMatchObject({
      id: otherBranch.branchId,
      isOnDuty: false,
    });

    const deactivated = await http
      .delete(`/employees/${candidate.id}`)
      .set(bearer(owner.token));

    expect(deactivated.status).toBe(200);
    expect(deactivated.body.isActive).toBe(false);

    const listed = await http
      .get('/employees')
      .set(bearer(owner.token));

    expect(listed.body).toHaveLength(0);

    const withInactive = await http
      .get('/employees')
      .query({ includeInactive: 'true' })
      .set(bearer(owner.token));

    expect(withInactive.body).toHaveLength(1);
  });
});
