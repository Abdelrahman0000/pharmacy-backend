import { GUARDS_METADATA } from '@nestjs/common/constants';

import { BatchesController } from '../batches/batches.controller.js';
import { BranchProductsController } from '../branch-products/branch-products.controller.js';
import { BranchesController } from '../branches/branches.controller.js';
import { CartController } from '../cart/cart.controller.js';
import { CategoriesController } from '../categories/categories.controller.js';
import { CheckoutController } from '../checkout/checkout.controller.js';
import { DeliveryController } from '../delivery/delivery.controller.js';
import { InventoryController } from '../inventory/inventory.controller.js';
import { OrdersController } from '../orders/orders.controller.js';
import { ProductsController } from '../products/products.controller.js';
import { PurchasesController } from '../purchases/purchases.controller.js';
import { SalesController } from '../sales/sales.controller.js';
import { SuppliersController } from '../suppliers/suppliers.controller.js';
import { UsersController } from '../users/users.controller.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { PermissionsGuard } from './guards/permissions.guard.js';

type ControllerClass = new (...args: never[]) => object;

type HandlerInfo = { name: string; permissions: string[]; guards: string[] };

function handlersOf(controller: ControllerClass): HandlerInfo[] {
  const prototype = controller.prototype as Record<string, unknown>;
  const classGuards = ((Reflect.getMetadata(GUARDS_METADATA, controller) ?? []) as { name?: string }[]).map(
    (guard) => guard.name ?? 'unknown',
  );
  const handlers: HandlerInfo[] = [];

  for (const name of Object.getOwnPropertyNames(prototype)) {
    const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;

    if (typeof handler !== 'function' || name === 'constructor') {
      continue;
    }

    const methodGuards = ((Reflect.getMetadata(GUARDS_METADATA, handler) ?? []) as { name?: string }[]).map(
      (guard) => guard.name ?? 'unknown',
    );
    const permissions = (Reflect.getMetadata('permissions', handler) as string[] | undefined) ?? [];

    handlers.push({ name, permissions, guards: [...classGuards, ...methodGuards] });
  }

  return handlers;
}

const expectedPermissions: [ControllerClass, string[]][] = [
  [BatchesController, ['MANAGE_BATCHES', 'VIEW_BATCHES']],
  [BranchProductsController, ['MANAGE_BRANCH_PRODUCTS']],
  [CategoriesController, ['MANAGE_PRODUCTS', 'VIEW_ALL_PRODUCTS']],
  [BranchesController, ['MANAGE_BRANCHES']],
  [DeliveryController, ['MANAGE_BRANCHES', 'MANAGE_DELIVERY', 'PROCESS_DELIVERY_RETURNS']],
  [
    InventoryController,
    [
      'APPROVE_STOCK_REQUESTS',
      'CREATE_STOCK_IN_REQUEST',
      'CREATE_STOCK_OUT_REQUEST',
      'REJECT_STOCK_REQUESTS',
      'TRANSFER_STOCK',
      'VIEW_BATCHES',
      'VIEW_INVENTORY_MOVEMENTS',
      'VIEW_STOCK_REQUESTS',
    ],
  ],
  [OrdersController, ['MANAGE_ORDERS', 'VIEW_ORDERS']],
  [ProductsController, ['MANAGE_PRODUCTS', 'VIEW_ALL_PRODUCTS']],
  [
    PurchasesController,
    [
      'APPROVE_PURCHASES',
      'CANCEL_PURCHASES',
      'CREATE_PURCHASES',
      'UPDATE_PURCHASES',
      'VIEW_PURCHASES',
    ],
  ],
  [
    SalesController,
    ['CANCEL_SALES', 'CREATE_SALES', 'CREATE_SALES_RETURNS', 'VIEW_SALES', 'VIEW_SALES_RETURNS'],
  ],
  [SuppliersController, ['MANAGE_SUPPLIERS', 'VIEW_SUPPLIERS']],
  [UsersController, ['VIEW_USER_DETAILS', 'VIEW_USERS']],
];

const allControllers: ControllerClass[] = [
  BatchesController,
  BranchProductsController,
  BranchesController,
  CartController,
  CheckoutController,
  DeliveryController,
  InventoryController,
  OrdersController,
  ProductsController,
  PurchasesController,
  SalesController,
  SuppliersController,
  UsersController,
];

describe('Controller permission wiring', () => {
  for (const [controller, expected] of expectedPermissions) {
    it(`${controller.name} declares exactly the expected permission codes`, () => {
      const declared = new Set<string>();

      for (const handler of handlersOf(controller)) {
        handler.permissions.forEach((permission) => declared.add(permission));
      }

      expect([...declared].sort()).toEqual([...expected].sort());
    });
  }

  it('guards every route that declares a permission with JwtAuthGuard and PermissionsGuard', () => {
    const unguarded: string[] = [];

    for (const controller of allControllers) {
      for (const handler of handlersOf(controller)) {
        if (handler.permissions.length === 0) {
          continue;
        }

        if (!handler.guards.includes(JwtAuthGuard.name)) {
          unguarded.push(`${controller.name}.${handler.name} is missing JwtAuthGuard`);
        }

        if (!handler.guards.includes(PermissionsGuard.name)) {
          unguarded.push(`${controller.name}.${handler.name} is missing PermissionsGuard`);
        }
      }
    }

    expect(unguarded).toEqual([]);
  });

  it('protects every cart and checkout route with the JWT guard', () => {
    const unguarded: string[] = [];

    for (const controller of [CartController, CheckoutController]) {
      for (const handler of handlersOf(controller)) {
        if (!handler.guards.includes(JwtAuthGuard.name)) {
          unguarded.push(`${controller.name}.${handler.name}`);
        }
      }
    }

    expect(unguarded).toEqual([]);
  });

  it('leaves only the deliberately public product routes unguarded', () => {
    const publicRoutes = handlersOf(ProductsController)
      .filter((handler) => handler.guards.length === 0)
      .map((handler) => handler.name)
      .sort();

    expect(publicRoutes).toEqual(['filter', 'findAll', 'findOne']);
  });

  it('leaves only the deliberately public category routes unguarded', () => {
    const publicRoutes = handlersOf(CategoriesController)
      .filter((handler) => handler.guards.length === 0)
      .map((handler) => handler.name)
      .sort();

    expect(publicRoutes).toEqual(['findAll', 'findOne']);
  });
});
