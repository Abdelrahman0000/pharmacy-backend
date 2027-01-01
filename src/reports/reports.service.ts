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
      branchStatusCounts,
      inventoryRows,
      branchProducts,
      expiredBatches,
      expiringBatches,
      purchases,
      activeSuppliers,
      tripsByStatus,
      purchasesRows,
      returnsRows,
      ordersByService,
      stockMovementsByType,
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
      can('VIEW_ORDERS') ? this.prisma.order.groupBy({
        by: ['status'],
        where: orderWhere,
        _count: { _all: true },
        orderBy: { status: 'asc' },
      }) : Promise.resolve([]),
      this.prisma.sales.findMany({
        where: salesWhere,
        select: { id: true, userId: true, branchId: true, createdAt: true, totalAmount: true },
        orderBy: { createdAt: 'asc' },
      }),
      can('VIEW_ORDERS') ? this.prisma.order.findMany({
        where: orderWhere,
        select: { placedAt: true, status: true },
      }) : Promise.resolve([]),
      this.prisma.salesItem.findMany({
        where: { sales: salesWhere },
        select: {
          product: { select: { id: true, name: true } },
          quantity: true,
          unitPrice: true,
          sales: { select: { branchId: true, createdAt: true } },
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
          salesReturn: { select: { createdAt: true } },
          salesItem: {
            select: { batch: { select: { purchaseItems: { where: { purchase: { status: 'APPROVED' } }, select: { quantity: true, unitCost: true } } } } },
          },
        },
      }),
      this.prisma.user.findMany({
        where: staffWhere,
        select: { role: { select: { name: true } }, branches: { where: { endedAt: null, branch: { isActive: true }, ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}) }, select: { branchId: true, branch: { select: { name: true } } } } },
      }),
      this.prisma.branch.findMany({ where: { isActive: true, ...(scopedBranchIds ? { id: { in: scopedBranchIds } } : {}) }, orderBy: { id: 'asc' }, select: { id: true, name: true } }),
      this.prisma.branch.groupBy({ by: ['isActive'], where: scopedBranchIds ? { id: { in: scopedBranchIds } } : {}, _count: { _all: true }, orderBy: { isActive: 'desc' } }),
      this.prisma.inventory.findMany({
        where: { ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}), branch: { isActive: true } },
        select: { branchId: true, quantity: true, reservedQuantity: true, batch: { select: { productId: true, expiryDate: true } } },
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
      this.prisma.deliveryTrip.groupBy({
        by: ['status'],
        where: { createdAt: { gte: from, lt: toExclusive }, ...(scopedBranchIds ? { branchId: { in: scopedBranchIds } } : {}) },
        _count: { _all: true },
        orderBy: { status: 'asc' },
      }),
      this.prisma.purchase.findMany({ where: purchaseWhere, select: { createdAt: true, totalAmount: true, supplier: { select: { id: true, name: true } } } }),
      this.prisma.salesReturn.findMany({
        where: { createdAt: { gte: from, lt: toExclusive }, ...(scopedBranchIds ? { sales: { branchId: { in: scopedBranchIds } } } : {}) },
        select: { createdAt: true, totalAmount: true },
      }),
      can('VIEW_ORDERS') ? this.prisma.order.groupBy({ by: ['service'], where: orderWhere, _count: { _all: true }, orderBy: { service: 'asc' } }) : Promise.resolve([]),
      this.prisma.stockMovement.groupBy({
        by: ['type'],
        where: { createdAt: { gte: from, lt: toExclusive }, ...(scopedBranchIds ? { inventory: { branchId: { in: scopedBranchIds } } } : {}) },
        _count: { _all: true },
        _sum: { quantity: true },
        orderBy: { type: 'asc' },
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
    const productTotals = new Map<number, { productId: number; productName: string; units: number; salesTotal: number }>();
    const branchProfit = new Map<number, { grossProfit: number; soldUnits: number; costedUnits: number }>();
    const profitByDay = new Map<string, { grossProfit: number; soldUnits: number; costedUnits: number; returnedMargin: number; returnedUnits: number; returnedCostedUnits: number }>();
    for (const item of salesItems) {
      soldUnits += item.quantity;
      const product = productTotals.get(item.product.id) ?? { productId: item.product.id, productName: item.product.name, units: 0, salesTotal: 0 };
      product.units += item.quantity;
      product.salesTotal += Number(item.unitPrice) * item.quantity;
      productTotals.set(item.product.id, product);
      const date = item.sales.createdAt.toISOString().slice(0, 10);
      const day = profitByDay.get(date) ?? { grossProfit: 0, soldUnits: 0, costedUnits: 0, returnedMargin: 0, returnedUnits: 0, returnedCostedUnits: 0 };
      day.soldUnits += item.quantity;
      profitByDay.set(date, day);
      const branch = branchProfit.get(item.sales.branchId) ?? { grossProfit: 0, soldUnits: 0, costedUnits: 0 };
      branch.soldUnits += item.quantity;
      const unitCost = costFor(item.batch.purchaseItems);
      if (unitCost === null) {
        branchProfit.set(item.sales.branchId, branch);
        continue;
      }
      costedUnits += item.quantity;
      grossProfit += (Number(item.unitPrice) - unitCost) * item.quantity;
      day.costedUnits += item.quantity;
      day.grossProfit += (Number(item.unitPrice) - unitCost) * item.quantity;
      branch.costedUnits += item.quantity;
      branch.grossProfit += (Number(item.unitPrice) - unitCost) * item.quantity;
      branchProfit.set(item.sales.branchId, branch);
    }
    let returnedUnits = 0;
    let returnedCostedUnits = 0;
    let returnedMargin = 0;
    for (const item of returnItems) {
      returnedUnits += item.quantity;
      const date = item.salesReturn.createdAt.toISOString().slice(0, 10);
      const day = profitByDay.get(date) ?? { grossProfit: 0, soldUnits: 0, costedUnits: 0, returnedMargin: 0, returnedUnits: 0, returnedCostedUnits: 0 };
      day.returnedUnits += item.quantity;
      const unitCost = costFor(item.salesItem.batch.purchaseItems);
      if (unitCost === null) {
        profitByDay.set(date, day);
        continue;
      }
      returnedCostedUnits += item.quantity;
      returnedMargin += (Number(item.unitPrice) - unitCost) * item.quantity;
      day.returnedCostedUnits += item.quantity;
      day.returnedMargin += (Number(item.unitPrice) - unitCost) * item.quantity;
      profitByDay.set(date, day);
    }
    const profitComplete = costedUnits === soldUnits && returnedCostedUnits === returnedUnits;
    const daily = new Map<string, { sales: number; orders: number; units: number; returns: number }>();
    for (const sale of salesRows) {
      const date = sale.createdAt.toISOString().slice(0, 10);
      const point = daily.get(date) ?? { sales: 0, orders: 0, units: 0, returns: 0 };
      point.sales += Number(sale.totalAmount);
      daily.set(date, point);
    }
    for (const item of salesItems) {
      const date = item.sales.createdAt.toISOString().slice(0, 10);
      const point = daily.get(date) ?? { sales: 0, orders: 0, units: 0, returns: 0 };
      point.units += item.quantity;
      daily.set(date, point);
    }
    for (const item of returnsRows) {
      const date = item.createdAt.toISOString().slice(0, 10);
      const point = daily.get(date) ?? { sales: 0, orders: 0, units: 0, returns: 0 };
      point.returns += Number(item.totalAmount);
      daily.set(date, point);
    }
    for (const order of orderRows) {
      const date = order.placedAt.toISOString().slice(0, 10);
      const point = daily.get(date) ?? { sales: 0, orders: 0, units: 0, returns: 0 };
      point.orders += 1;
      daily.set(date, point);
    }
    for (const day = new Date(from); day <= to; day.setUTCDate(day.getUTCDate() + 1)) {
      const date = day.toISOString().slice(0, 10);
      if (!daily.has(date)) daily.set(date, { sales: 0, orders: 0, units: 0, returns: 0 });
    }
    const customerSales = new Map<number, number>();
    for (const sale of salesRows) if (sale.userId !== null) customerSales.set(sale.userId, (customerSales.get(sale.userId) ?? 0) + 1);
    const uniqueCustomers = customerSales.size;
    const repeatCustomers = [...customerSales.values()].filter((count) => count > 1).length;
    const purchasesByDay = new Map<string, { amount: number; count: number }>();
    for (const purchase of purchasesRows) {
      const date = purchase.createdAt.toISOString().slice(0, 10);
      const point = purchasesByDay.get(date) ?? { amount: 0, count: 0 };
      point.amount += Number(purchase.totalAmount);
      point.count += 1;
      purchasesByDay.set(date, point);
    }
    const supplierTotals = new Map<number, { supplierId: number; supplierName: string; amount: number; purchaseCount: number }>();
    for (const purchase of purchasesRows) {
      const supplier = supplierTotals.get(purchase.supplier.id) ?? { supplierId: purchase.supplier.id, supplierName: purchase.supplier.name, amount: 0, purchaseCount: 0 };
      supplier.amount += Number(purchase.totalAmount);
      supplier.purchaseCount += 1;
      supplierTotals.set(purchase.supplier.id, supplier);
    }
    const staffByRole = new Map<string, number>();
    const staffByBranch = new Map<number, { branchId: number; branchName: string; count: number }>(activeBranches.map((branch) => [branch.id, { branchId: branch.id, branchName: branch.name, count: 0 }]));
    for (const member of staff) {
      staffByRole.set(member.role.name, (staffByRole.get(member.role.name) ?? 0) + 1);
      for (const assignment of member.branches) {
        const current = staffByBranch.get(assignment.branchId) ?? { branchId: assignment.branchId, branchName: assignment.branch.name, count: 0 };
        current.count += 1;
        staffByBranch.set(assignment.branchId, current);
      }
    }
    const stockByProduct = new Map<string, number>();
    let totalUnits = 0;
    let reservedUnits = 0;
    let availableUnits = 0;
    const stockByBranch = new Map<number, { branchId: number; totalUnits: number; reservedUnits: number; availableUnits: number }>(activeBranches.map((branch) => [branch.id, { branchId: branch.id, totalUnits: 0, reservedUnits: 0, availableUnits: 0 }]));
    for (const row of inventoryRows) {
      const available = Math.max(0, row.quantity - row.reservedQuantity);
      const sellableAvailable = row.batch.expiryDate >= now ? available : 0;
      totalUnits += row.quantity;
      reservedUnits += row.reservedQuantity;
      availableUnits += sellableAvailable;
      const branchStock = stockByBranch.get(row.branchId) ?? { branchId: row.branchId, totalUnits: 0, reservedUnits: 0, availableUnits: 0 };
      branchStock.totalUnits += row.quantity;
      branchStock.reservedUnits += row.reservedQuantity;
      branchStock.availableUnits += sellableAvailable;
      stockByBranch.set(row.branchId, branchStock);
      const key = `${row.branchId}:${row.batch.productId}`;
      stockByProduct.set(key, (stockByProduct.get(key) ?? 0) + sellableAvailable);
    }
    const outOfStockProducts = branchProducts.filter((item) => (stockByProduct.get(`${item.branchId}:${item.productId}`) ?? 0) <= 0).length;
    const salesByBranchMap = new Map<number, { salesCount: number; salesTotal: number }>();
    for (const sale of salesRows) {
      const point = salesByBranchMap.get(sale.branchId) ?? { salesCount: 0, salesTotal: 0 };
      point.salesCount += 1;
      point.salesTotal += Number(sale.totalAmount);
      salesByBranchMap.set(sale.branchId, point);
    }
    const names = new Map(activeBranches.map((branch) => [branch.id, branch.name]));
    return {
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      metrics: {
        salesTotal: sales._sum.totalAmount?.toString() ?? '0',
        returnsTotal: returns._sum.totalAmount?.toString() ?? '0',
        returnsCount: returns._count._all,
        netSales: (Number(sales._sum.totalAmount ?? 0) - Number(returns._sum.totalAmount ?? 0)).toFixed(2),
        salesCount: sales._count._all,
        averageSale: sales._avg.totalAmount?.toString() ?? '0',
        soldUnits,
        returnedUnits,
        netUnits: soldUnits - returnedUnits,
        grossProfit: profitComplete ? grossProfit.toFixed(2) : null,
        grossProfitAfterReturns: profitComplete ? (grossProfit - returnedMargin).toFixed(2) : null,
        costCoveragePercent: soldUnits === 0 ? 100 : Math.round((costedUnits / soldUnits) * 100),
        orderCount: can('VIEW_ORDERS') ? orderRows.length : null,
        activeStaff: can('MANAGE_EMPLOYEES') ? staff.length : null,
        activeBranches: can('MANAGE_BRANCHES') ? activeBranches.length : null,
        inactiveBranches: can('MANAGE_BRANCHES') ? branchStatusCounts.find((item) => !item.isActive)?._count._all ?? 0 : null,
        activeSuppliers: can('VIEW_PURCHASES') ? activeSuppliers : null,
        newCustomers,
        uniqueCustomers: can('VIEW_USERS') ? uniqueCustomers : null,
        repeatCustomers: can('VIEW_USERS') ? repeatCustomers : null,
        repeatCustomerRate: can('VIEW_USERS') && uniqueCustomers > 0 ? Math.round((repeatCustomers / uniqueCustomers) * 100) : can('VIEW_USERS') ? 0 : null,
        totalStockUnits: can('VIEW_BATCHES') ? totalUnits : null,
        reservedStockUnits: can('VIEW_BATCHES') ? reservedUnits : null,
        availableStockUnits: can('VIEW_BATCHES') ? availableUnits : null,
        expiredBatches: can('VIEW_BATCHES') ? expiredBatches : null,
        expiringBatches: can('VIEW_BATCHES') ? expiringBatches : null,
        outOfStockProducts: can('VIEW_BATCHES') ? outOfStockProducts : null,
        purchaseCount: can('VIEW_PURCHASES') ? purchases._count._all : null,
        purchaseTotal: can('VIEW_PURCHASES') ? purchases._sum.totalAmount?.toString() ?? '0' : null,
      },
      charts: {
         salesTrend: [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, point]) => ({ date, ...point })),
        profitTrend: [...daily.keys()].sort().map((date) => {
          const point = profitByDay.get(date) ?? { grossProfit: 0, soldUnits: 0, costedUnits: 0, returnedMargin: 0, returnedUnits: 0, returnedCostedUnits: 0 };
          return {
            date,
            grossProfit: point.soldUnits === point.costedUnits ? Number(point.grossProfit.toFixed(2)) : null,
            grossProfitAfterReturns: point.soldUnits === point.costedUnits && point.returnedUnits === point.returnedCostedUnits ? Number((point.grossProfit - point.returnedMargin).toFixed(2)) : null,
          };
        }),
        purchasesTrend: [...daily.keys()].sort().map((date) => ({ date, ...(purchasesByDay.get(date) ?? { amount: 0, count: 0 }) })),
        topSuppliers: can('VIEW_PURCHASES') ? [...supplierTotals.values()].sort((a, b) => b.amount - a.amount).slice(0, 10) : [],
        returnsTrend: returnsRows.map((item) => ({ date: item.createdAt.toISOString().slice(0, 10), amount: Number(item.totalAmount) })),
        topProducts: [...productTotals.values()].sort((a, b) => b.units - a.units).slice(0, 10),
        branchProfit: [...branchProfit.entries()].map(([branchId, point]) => ({
          branchId,
          branchName: names.get(branchId) ?? 'فرع غير معروف',
          grossProfit: point.soldUnits === point.costedUnits ? Number(point.grossProfit.toFixed(2)) : null,
        })),
        ordersByService: can('VIEW_ORDERS') ? ordersByService.map((item) => ({ service: item.service, count: item._count._all })) : [],
        stockMovementsByType: can('VIEW_INVENTORY_MOVEMENTS') ? stockMovementsByType.map((item) => ({ type: item.type, count: item._count._all, quantity: item._sum.quantity ?? 0 })) : [],
        ordersByStatus: can('VIEW_ORDERS') ? ordersByStatus.map((item) => ({ status: item.status, count: item._count._all })) : [],
        salesByBranch: [...salesByBranchMap.entries()].map(([branchId, point]) => ({ branchId, branchName: names.get(branchId) ?? 'فرع غير معروف', ...point })),
        staffByRole: can('MANAGE_EMPLOYEES') ? [...staffByRole.entries()].map(([role, count]) => ({ role, count })) : [],
        branchesByStatus: can('MANAGE_BRANCHES') ? branchStatusCounts.map((item) => ({ status: item.isActive ? 'ACTIVE' : 'INACTIVE', count: item._count._all })) : [],
        staffByBranch: can('MANAGE_EMPLOYEES') ? [...staffByBranch.values()] : [],
        stockByBranch: can('VIEW_BATCHES') ? [...stockByBranch.values()].map((item) => ({ ...item, branchName: names.get(item.branchId) ?? 'فرع غير معروف' })) : [],
        tripsByStatus: can('MANAGE_DELIVERY') ? tripsByStatus.map((item) => ({ status: item.status, count: item._count._all })) : [],
      },
    };
  }

}