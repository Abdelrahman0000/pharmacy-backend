import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private parseDate(value: string | undefined, fallback: Date, field: string) {
    if (value === undefined) return fallback;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException(field + ' must use YYYY-MM-DD');
    }
    const parsed = new Date(value + 'T00:00:00.000Z');
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new BadRequestException(field + ' is not a valid date');
    }
    return parsed;
  }

  async summary(userId: number, query: { from?: string; to?: string; branchId?: number }) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: { where: { endedAt: null, branch: { isActive: true } }, select: { branchId: true } },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    const branchIds = actor.branches.map((item) => item.branchId);
    if (query.branchId !== undefined && (!Number.isInteger(query.branchId) || query.branchId <= 0)) {
      throw new BadRequestException('branchId must be a positive integer');
    }
    if (actor.role.name !== 'COMPANY_OWNER' && query.branchId !== undefined && !branchIds.includes(query.branchId)) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }

    const now = new Date();
    const defaultTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const defaultFrom = new Date(defaultTo);
    defaultFrom.setUTCDate(defaultFrom.getUTCDate() - 29);
    const from = this.parseDate(query.from, defaultFrom, 'from');
    const to = this.parseDate(query.to, defaultTo, 'to');
    if (from > to) throw new BadRequestException('from must be on or before to');
    const toExclusive = new Date(to);
    toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);

    const scopedBranchIds = query.branchId !== undefined
      ? [query.branchId]
      : actor.role.name === 'COMPANY_OWNER' ? undefined : branchIds;

    const salesWhere: Prisma.SalesWhereInput = {
      status: 'COMPLETED',
      createdAt: { gte: from, lt: toExclusive },
      ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}),
    };
    const ordersWhere: Prisma.OrderWhereInput = {
      createdAt: { gte: from, lt: toExclusive },
      ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}),
    };
    const returnsWhere: Prisma.SalesReturnWhereInput = {
      createdAt: { gte: from, lt: toExclusive },
      ...(scopedBranchIds ? { sales: { branchId: { in: scopedBranchIds } } } : {}),
    };

    const [sales, returns, ordersByStatus, salesByBranch, branches] = await Promise.all([
      this.prisma.sales.aggregate({
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalAmount: true },
        _avg: { totalAmount: true },
      }),
      this.prisma.salesReturn.aggregate({
        where: returnsWhere,
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.order.groupBy({
        by: ['status'],
        where: ordersWhere,
        _count: { _all: true },
        orderBy: { status: 'asc' },
      }),
      this.prisma.sales.groupBy({
        by: ['branchId'],
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalAmount: true },
        orderBy: { branchId: 'asc' },
      }),
      this.prisma.branch.findMany({
        where: scopedBranchIds ? { id: { in: scopedBranchIds } } : { isActive: true },
        select: { id: true, name: true },
      }),
    ]);

    const branchNames = new Map(branches.map((item) => [item.id, item.name]));
    return {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      salesCount: sales._count._all,
      salesTotal: sales._sum.totalAmount?.toString() ?? '0',
      averageSale: sales._avg.totalAmount?.toString() ?? '0',
      returnsCount: returns._count._all,
      returnsTotal: returns._sum.totalAmount?.toString() ?? '0',
      ordersByStatus: ordersByStatus.map((item) => ({ status: item.status, count: item._count._all })),
      salesByBranch: salesByBranch.map((item) => ({
        branchId: item.branchId,
        branchName: branchNames.get(item.branchId) ?? 'فرع غير معروف',
        salesCount: item._count._all,
        salesTotal: item._sum.totalAmount?.toString() ?? '0',
      })),
    };
  }
}
