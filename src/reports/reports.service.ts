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
        role: { select: { name: true, isActive: true, permissions: { where: { permission: { isActive: true } }, select: { permission: { select: { code: true } } } } } },
        branches: { where: { endedAt: null, branch: { isActive: true } }, select: { branchId: true } },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    const branchIds = actor.branches.map((item) => item.branchId);
    const permissionCodes = new Set(actor.role.permissions.map((item) => item.permission.code));
    const can = (permission: string) => actor.role.name === 'COMPANY_OWNER' || permissionCodes.has(permission);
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
        where: scopedBranchIds ? { id: { in: scopedBranchIds } } : {},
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

  async dashboard(userId: number, query: { from?: string; to?: string; branchId?: number }) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        role: { select: { name: true, isActive: true, permissions: { where: { permission: { isActive: true } }, select: { permission: { select: { code: true } } } } } },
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
    const branchFilter = scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {};
    const salesWhere: Prisma.SalesWhereInput = {
      status: 'COMPLETED',
      createdAt: { gte: from, lt: toExclusive },
      ...branchFilter,
    };
    const orderWhere: Prisma.OrderWhereInput = {
      placedAt: { gte: from, lt: toExclusive },
      ...branchFilter,
    };
    const purchaseWhere: Prisma.PurchaseWhereInput = {
      status: 'APPROVED',
      createdAt: { gte: from, lt: toExclusive },
      ...branchFilter,
    };
    const staffWhere: Prisma.UserWhereInput = {
      isActive: true,
      role: { name: { in: ['EMPLOYEE', 'BRANCH_MANAGER', 'MULTI_BRANCH_MANAGER'] } },
      ...(scopedBranchIds ? { branches: { some: { endedAt: null, branchId: { in: scopedBranchIds } } } } : {}),
    };

    const [
      sales,
      returns,
      ordersByStatus,
      salesRows,
      orderRows,
      salesItems,
      returnItems,
      staff,
      activeBranches,
      inventoryRows,
      branchProducts,
      expiredBatches,
      expiringBatches,
      purchases,
      activeSuppliers,
      newCustomers,
      tripsByStatus,
    ] = await Promise.all([
      this.prisma.sales.aggregate({
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalAmount: true },
        _avg: { totalAmount: true },
      }),
      this.prisma.salesReturn.aggregate({
        where: {
          createdAt: { gte: from, lt: toExclusive },
          ...(scopedBranchIds ? { sales: { branchId: { in: scopedBranchIds } } } : {}),
        },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.order.groupBy({
        by: ['status'],
        where: orderWhere,
        _count: { _all: true },
        orderBy: { status: 'asc' },
      }),
      this.prisma.sales.findMany({
        where: salesWhere,
        select: { id: true, userId: true, branchId: true, createdAt: true, totalAmount: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.order.findMany({
        where: orderWhere,
        select: { placedAt: true, status: true },
      }),
      this.prisma.salesItem.findMany({
        where: { sales: salesWhere },
        select: {
          quantity: true,
          unitPrice: true,
          batch: { select: { purchaseItems: { where: { purchase: { status: 'APPROVED' } }, select: { quantity: true, unitCost: true } } } },
        },
      }),
      this.prisma.salesReturnItem.findMany({
        where: {
          salesReturn: {
            createdAt: { gte: from, lt: toExclusive },
            ...(scopedBranchIds ? { sales: { branchId: { in: scopedBranchIds } } } : {}),
          },
        },
        select: {
          quantity: true,
          unitPrice: true,
          salesItem: {
            select: { batch: { select: { purchaseItems: { where: { purchase: { status: 'APPROVED' } }, select: { quantity: true, unitCost: true } } } } },
          },
        },
      }),
      this.prisma.user.findMany({
        where: staffWhere,
        select: { role: { select: { name: true } } },
      }),
      this.prisma.branch.count({ where: { isActive: true, ...(scopedBranchIds ? { id: { in: scopedBranchIds } } : {}) } }),
      this.prisma.inventory.findMany({
        where: { ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}), branch: { isActive: true } },
        select: { branchId: true, quantity: true, reservedQuantity: true, batch: { select: { productId: true } } },
      }),
      this.prisma.branchProduct.findMany({
        where: { isAvailable: true, branch: { isActive: true, ...(scopedBranchIds ? { id: { in: scopedBranchIds } } : {}) } },
        select: { productId: true, branchId: true },
      }),
      this.prisma.inventory.count({
        where: { quantity: { gt: 0 }, batch: { expiryDate: { lt: now } }, ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}) },
      }),
      this.prisma.inventory.count({
        where: {
          quantity: { gt: 0 },
          batch: { expiryDate: { gte: now, lte: new Date(now.getTime() + 30 * 86400000) } },
          ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}),
        },
      }),
      this.prisma.purchase.aggregate({
        where: purchaseWhere,
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.supplier.count({ where: { isActive: true } }),
      Promise.resolve(0),
      this.prisma.deliveryTrip.groupBy({
        by: ['status'],
        where: { createdAt: { gte: from, lt: toExclusive }, ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}) },
        _count: { _all: true },
        orderBy: { status: 'asc' },
      }),
    ]);

    const newCustomers = can('VIEW_USERS') ? await this.prisma.user.count({ where: { id: { in: [...new Set(salesRows.map((sale) => sale.userId).filter((id): id is number => id !== null))] }, role: { name: 'CUSTOMER' }, createdAt: { gte: from, lt: toExclusive } } }) : null;
    const costFor = (items: { quantity: number; unitCost: Prisma.Decimal }[]) => {
      const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
      if (quantity === 0) return null;
      return items.reduce((sum, item) => sum + Number(item.unitCost) * item.quantity, 0) / quantity;
    };
    let soldUnits = 0;
    let costedUnits = 0;
    let grossProfit = 0;
    for (const item of salesItems) {
      soldUnits += item.quantity;
      const unitCost = costFor(item.batch.purchaseItems);
      if (unitCost === null) continue;
      costedUnits += item.quantity;
      grossProfit += (Number(item.unitPrice) - unitCost) * item.quantity;
    }
    let returnedUnits = 0;
    let returnedCostedUnits = 0;
    let returnedMargin = 0;
    for (const item of returnItems) {
      returnedUnits += item.quantity;
      const unitCost = costFor(item.salesItem.batch.purchaseItems);
      if (unitCost === null) continue;
      returnedCostedUnits += item.quantity;
      returnedMargin += (Number(item.unitPrice) - unitCost) * item.quantity;
    }
    const profitComplete = costedUnits === soldUnits && returnedCostedUnits === returnedUnits;
    const daily = new Map<string, { sales: number; orders: number }>();
    for (const sale of salesRows) {
      const date = sale.createdAt.toISOString().slice(0, 10);
      const point = daily.get(date) ?? { sales: 0, orders: 0 };
      point.sales += Number(sale.totalAmount);
      daily.set(date, point);
    }
    for (const order of orderRows) {
      const date = order.placedAt.toISOString().slice(0, 10);
      const point = daily.get(date) ?? { sales: 0, orders: 0 };
      point.orders += 1;
      daily.set(date, point);
    }
    const staffByRole = new Map<string, number>();
    for (const member of staff) staffByRole.set(member.role.name, (staffByRole.get(member.role.name) ?? 0) + 1);
    const stockByProduct = new Map<string, number>();
    let totalUnits = 0;
    let reservedUnits = 0;
    for (const row of inventoryRows) {
      const available = Math.max(0, row.quantity - row.reservedQuantity);
      totalUnits += row.quantity;
      reservedUnits += row.reservedQuantity;
      const key = `${row.branchId}:${row.batch.productId}`;
      stockByProduct.set(key, (stockByProduct.get(key) ?? 0) + available);
    }
    const outOfStockProducts = new Set(
      branchProducts.filter((item) => (stockByProduct.get(`${item.branchId}:${item.productId}`) ?? 0) <= 0).map((item) => item.productId),
    ).size;
    const salesByBranchMap = new Map<number, { salesCount: number; salesTotal: number }>();
    for (const sale of salesRows) {
      const point = salesByBranchMap.get(sale.branchId) ?? { salesCount: 0, salesTotal: 0 };
      point.salesCount += 1;
      point.salesTotal += Number(sale.totalAmount);
      salesByBranchMap.set(sale.branchId, point);
    }
    const branchNames = await this.prisma.branch.findMany({
      where: { id: { in: [...salesByBranchMap.keys()] } },
      select: { id: true, name: true },
    });
    const names = new Map(branchNames.map((branch) => [branch.id, branch.name]));
    return {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      metrics: {
        salesTotal: sales._sum.totalAmount?.toString() ?? '0',
        returnsTotal: returns._sum.totalAmount?.toString() ?? '0',
        netSales: (Number(sales._sum.totalAmount ?? 0) - Number(returns._sum.totalAmount ?? 0)).toFixed(2),
        salesCount: sales._count._all,
        averageSale: sales._avg.totalAmount?.toString() ?? '0',
        soldUnits,
        returnedUnits,
        netUnits: soldUnits - returnedUnits,
        grossProfit: profitComplete ? grossProfit.toFixed(2) : null,
        grossProfitAfterReturns: profitComplete ? (grossProfit - returnedMargin).toFixed(2) : null,
        costCoveragePercent: soldUnits === 0 ? 100 : Math.round((costedUnits / soldUnits) * 100),
        orderCount: orderRows.length,
        activeStaff: can('MANAGE_EMPLOYEES') ? staff.length : null,
        activeBranches: can('MANAGE_BRANCHES') ? activeBranches : null,
        activeSuppliers: can('VIEW_PURCHASES') ? activeSuppliers : null,
        newCustomers,
        totalStockUnits: can('VIEW_BATCHES') ? totalUnits : null,
        reservedStockUnits: can('VIEW_BATCHES') ? reservedUnits : null,
        availableStockUnits: can('VIEW_BATCHES') ? Math.max(0, totalUnits - reservedUnits) : null,
        expiredBatches: can('VIEW_BATCHES') ? expiredBatches : null,
        expiringBatches: can('VIEW_BATCHES') ? expiringBatches : null,
        outOfStockProducts: can('VIEW_BATCHES') ? outOfStockProducts : null,
        purchaseCount: can('VIEW_PURCHASES') ? purchases._count._all : null,
        purchaseTotal: can('VIEW_PURCHASES') ? purchases._sum.totalAmount?.toString() ?? '0' : null,
      },
      charts: {
        salesTrend: [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, point]) => ({ date, ...point })),
        ordersByStatus: ordersByStatus.map((item) => ({ status: item.status, count: item._count._all })),
        salesByBranch: [...salesByBranchMap.entries()].map(([branchId, point]) => ({ branchId, branchName: names.get(branchId) ?? 'فرع غير معروف', ...point })),
        staffByRole: can('MANAGE_EMPLOYEES') ? [...staffByRole.entries()].map(([role, count]) => ({ role, count })) : [],
        tripsByStatus: can('MANAGE_DELIVERY') ? tripsByStatus.map((item) => ({ status: item.status, count: item._count._all })) : [],
      },
    };
  }

}