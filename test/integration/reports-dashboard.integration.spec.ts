import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ForbiddenException, BadRequestException } from '@nestjs/common';

import { ReportsService } from '../../src/reports/reports.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import { assignBranch, createBatch, createBranch, createInventory, createProduct, createRole, createUser, dateOnly } from './support/factories.js';

const prisma = createClient();
const reports = new ReportsService(prisma as unknown as PrismaService);

beforeEach(async () => {
  await truncateAll(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('ReportsService.dashboard', () => {
  it('returns a complete zero-filled date range and owner-wide active branch metrics', async () => {
    const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
    const owner = await createUser(prisma, ownerRole.id);
    const firstBranch = await createBranch(prisma);
    const secondBranch = await createBranch(prisma);
    const employeeRole = await createRole(prisma, 'EMPLOYEE');
    const employee = await createUser(prisma, employeeRole.id);
    await assignBranch(prisma, employee.id, firstBranch.id);
    const product = await createProduct(prisma);
    const batch = await createBatch(prisma, product.id);
    await createInventory(prisma, firstBranch.id, batch.id, 10, 2);

    const from = dateOnly(-2);
    const to = dateOnly(0);
    const middleDate = new Date(from + 'T00:00:00.000Z');
    middleDate.setUTCDate(middleDate.getUTCDate() + 1);
    const middle = middleDate.toISOString().slice(0, 10);
    const result = await reports.dashboard(owner.id, { from, to });

    expect(result.from).toBe(from);
    expect(result.to).toBe(to);
    expect(result.metrics.activeBranches).toBe(2);
    expect(result.metrics.activeStaff).toBe(1);
    expect(result.metrics.inactiveBranches).toBe(0);
    expect(result.metrics.orderCount).toBeNull();
    expect(result.charts.salesTrend).toHaveLength(3);
    expect(result.charts.salesTrend).toEqual([
      { date: from, sales: 0, orders: 0, units: 0, returns: 0 },
      { date: middle, sales: 0, orders: 0, units: 0, returns: 0 },
      { date: to, sales: 0, orders: 0, units: 0, returns: 0 },
    ]);
    expect(result.charts.staffByBranch).toEqual([
      { branchId: firstBranch.id, branchName: firstBranch.name, count: 1 },
      { branchId: secondBranch.id, branchName: secondBranch.name, count: 0 },
    ]);
    expect(result.charts.stockByBranch).toEqual([
      { branchId: firstBranch.id, totalUnits: 10, reservedUnits: 2, availableUnits: 8, branchName: firstBranch.name },
      { branchId: secondBranch.id, totalUnits: 0, reservedUnits: 0, availableUnits: 0, branchName: secondBranch.name },
    ]);
  });

  it('rejects invalid branch filters and prevents access outside assigned branches', async () => {
    const employeeRole = await createRole(prisma, 'EMPLOYEE');
    const employee = await createUser(prisma, employeeRole.id);
    const assignedBranch = await createBranch(prisma);
    const otherBranch = await createBranch(prisma);
    await assignBranch(prisma, employee.id, assignedBranch.id);

    await expect(reports.dashboard(employee.id, { branchId: 0 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(reports.dashboard(employee.id, { branchId: otherBranch.id })).rejects.toBeInstanceOf(ForbiddenException);

    const scoped = await reports.dashboard(employee.id, {});
    expect(scoped.metrics.activeBranches).toBeNull();
    expect(scoped.metrics.activeStaff).toBeNull();
    expect(scoped.metrics.orderCount).toBeNull();
    expect(scoped.charts.staffByBranch).toEqual([]);
    expect(scoped.charts.stockByBranch).toEqual([]);
  });
});
