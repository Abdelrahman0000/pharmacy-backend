/**
 * Delivery module e2e harness.
 *
 * Boots the real AppModule against TEST_DATABASE_URL (never the dev DB) and
 * exposes helpers for seeding the accounts, roles, permissions, job titles,
 * branches, zones and stock the Delivery test plan asks for.
 *
 * Nothing here changes application code or behaviour. The only substitution is
 * EmailService, which is replaced by a capture stub so the OTP flow can be
 * asserted without sending real mail through Resend.
 */
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';

import { AppModule } from '../../src/app.module.js';
import {
  ALL_PERMISSIONS,
  DIAGNOSTIC_GRANTS,
  ROLE_PERMISSIONS,
  SQL_SEED_GRANTS,
  type RoleName,
} from './rbac.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { EmailService } from '../../src/email/email.service.js';

export const TEST_PASSWORD = 'Passw0rd!Test';

import { emailMock } from '../helpers/email.mock.js';

export type CapturedOtp = { email: string; otp: string; orderNumber: string };

/** Backwards-compatible view of the e-mail mock used by the specs. */
export const outbox = {
  get otps(): CapturedOtp[] {
    return emailMock.sent;
  },
  get verification() {
    return emailMock.verification;
  },
  get reset() {
    return emailMock.reset;
  },
  clear() {
    emailMock.clear();
  },
};

export const emailStub = emailMock;

export type { RoleName } from './rbac.js';

/** The only job title the code references by name. */
export const DELIVERY_AGENT = 'DELIVERY_AGENT';

export class Harness {
  app!: INestApplication;
  prisma!: PrismaService;
  jwt!: JwtService;
  private passwordHash!: string;

  async init() {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailService)
      .useValue(emailStub)
      .compile();

    this.app = moduleRef.createNestApplication();

    // Mirrors src/main.ts exactly so validation behaviour is the real one.
    this.app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await this.app.init();

    this.prisma = this.app.get(PrismaService);
    this.jwt = this.app.get(JwtService);
    this.passwordHash = await argon2.hash(TEST_PASSWORD);
    outbox.clear();
  }

  async close() {
    await this.app.close();
  }

  http() {
    return this.app.getHttpServer();
  }

  async truncateAll() {
    const tables = await this.prisma.$queryRawUnsafe<{ tablename: string }[]>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
    );

    if (tables.length === 0) {
      return;
    }

    const list = tables.map((t) => `"${t.tablename}"`).join(', ');
    await this.prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`,
    );
  }

  /** Roles + permissions + role permissions. Returns id maps. */
  async seedRbac() {
    const roleIds = new Map<RoleName, number>();
    for (const name of Object.keys(ROLE_PERMISSIONS) as RoleName[]) {
      const role = await this.prisma.role.create({ data: { name } });
      roleIds.set(name, role.id);
    }

    const permissionIds = new Map<string, number>();
    for (const code of ALL_PERMISSIONS) {
      const permission = await this.prisma.permission.create({
        data: { code, name: code },
      });
      permissionIds.set(code, permission.id);
    }

    const link = async (role: RoleName, code: string) => {
      let permissionId = permissionIds.get(code);
      if (!permissionId) {
        const created = await this.prisma.permission.create({
          data: { code, name: code },
        });
        permissionId = created.id;
        permissionIds.set(code, permissionId);
      }
      await this.prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: roleIds.get(role)!,
            permissionId,
          },
        },
        update: {},
        create: { roleId: roleIds.get(role)!, permissionId },
      });
    };

    for (const [role, codes] of Object.entries(ROLE_PERMISSIONS)) {
      for (const code of codes) {
        await link(role as RoleName, code);
      }
    }

    if (process.env.SQL_SEED === '1') {
      for (const [code, roles] of Object.entries(SQL_SEED_GRANTS)) {
        for (const role of roles) {
          await link(role, code);
        }
      }
    }

    if (process.env.DIAGNOSTIC === '1') {
      for (const [code, roles] of Object.entries(DIAGNOSTIC_GRANTS)) {
        for (const role of roles) {
          await link(role, code);
        }
      }
    }

    const jobTitle = await this.prisma.jobTitle.create({
      data: { name: DELIVERY_AGENT, description: 'Delivery agent' },
    });

    return { roleIds, permissionIds, jobTitleId: jobTitle.id };
  }

  async grantPermission(role: RoleName, code: string) {
    const roleRow = await this.prisma.role.findUniqueOrThrow({
      where: { name: role },
    });
    const permission = await this.prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code, name: code },
    });

    await this.prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: roleRow.id,
          permissionId: permission.id,
        },
      },
      update: {},
      create: { roleId: roleRow.id, permissionId: permission.id },
    });
  }

  async revokePermission(role: RoleName, code: string) {
    const roleRow = await this.prisma.role.findUniqueOrThrow({
      where: { name: role },
    });
    const permission = await this.prisma.permission.findUniqueOrThrow({
      where: { code },
    });

    await this.prisma.rolePermission.deleteMany({
      where: { roleId: roleRow.id, permissionId: permission.id },
    });
  }

  async createUser(opts: {
    name: string;
    email: string;
    phone: string;
    role: RoleName;
    isActive?: boolean;
    isEmailVerified?: boolean;
    jobTitle?: string | null;
    jobTitleIsActive?: boolean;
    jobTitleEnded?: boolean;
    branches?: { branchId: number; isOnDuty?: boolean; endedAt?: Date | null }[];
  }) {
    const role = await this.prisma.role.findUniqueOrThrow({
      where: { name: opts.role },
    });

    const user = await this.prisma.user.create({
      data: {
        name: opts.name,
        email: opts.email,
        phone: opts.phone,
        password: this.passwordHash,
        roleId: role.id,
        isActive: opts.isActive ?? true,
        isEmailVerified: opts.isEmailVerified ?? true,
      },
    });

    if (opts.jobTitle) {
      const title = await this.prisma.jobTitle.upsert({
        where: { name: opts.jobTitle },
        update:
          opts.jobTitleIsActive === undefined
            ? {}
            : { isActive: opts.jobTitleIsActive },
        create: {
          name: opts.jobTitle,
          isActive: opts.jobTitleIsActive ?? true,
        },
      });

      await this.prisma.userJobTitle.create({
        data: {
          userId: user.id,
          jobTitleId: title.id,
          isPrimary: true,
          endedAt: opts.jobTitleEnded ? new Date() : null,
        },
      });
    }

    for (const branch of opts.branches ?? []) {
      await this.prisma.userBranch.create({
        data: {
          userId: user.id,
          branchId: branch.branchId,
          isOnDuty: branch.isOnDuty ?? false,
          endedAt: branch.endedAt ?? null,
        },
      });
    }

    return user;
  }

  async tokenFor(userId: number) {
    return this.jwt.signAsync({ sub: userId });
  }

  async createBranch(opts: {
    name: string;
    deliveryEnabled?: boolean;
    isActive?: boolean;
  }) {
    return this.prisma.branch.create({
      data: {
        name: opts.name,
        address: `${opts.name} address`,
        deliveryEnabled: opts.deliveryEnabled ?? true,
        isActive: opts.isActive ?? true,
        scheduledCapacityPerWindow: 20,
      },
    });
  }

  async createZone(opts: {
    governorate: string;
    city: string;
    name: string;
    isActive?: boolean;
  }) {
    return this.prisma.deliveryZone.create({
      data: {
        governorate: opts.governorate,
        city: opts.city,
        name: opts.name,
        isActive: opts.isActive ?? true,
      },
    });
  }

  async createProduct(opts: {
    name: string;
    branchId: number;
    sellingPrice?: number;
    isAvailable?: boolean;
    isActive?: boolean;
  }) {
    const product = await this.prisma.product.create({
      data: {
        name: opts.name,
        activeIngredient: 'Paracetamol',
        dosageForm: 'Tablet',
        manufacturer: 'Test Pharma',
        strength: '500mg',
        isActive: opts.isActive ?? true,
        requiresPrescription: false,
      },
    });

    await this.prisma.branchProduct.create({
      data: {
        branchId: opts.branchId,
        productId: product.id,
        sellingPrice: opts.sellingPrice ?? 50,
        isAvailable: opts.isAvailable ?? true,
      },
    });

    return product;
  }

  async seedStock(opts: {
    branchId: number;
    productId: number;
    batchNumber: string;
    quantity: number;
    expiryDate?: Date;
    reservedQuantity?: number;
  }) {
    const batch = await this.prisma.batch.create({
      data: {
        productId: opts.productId,
        batchNumber: opts.batchNumber,
        expiryDate:
          opts.expiryDate ?? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      },
    });

    const inventory = await this.prisma.inventory.create({
      data: {
        branchId: opts.branchId,
        batchId: batch.id,
        quantity: opts.quantity,
        reservedQuantity: opts.reservedQuantity ?? 0,
      },
    });

    return { batch, inventory };
  }

  /**
   * Seeds an order exactly the way checkout + orders.markReady leave it, so the
   * delivery endpoints see realistic rows (reserved allocations, a delivery row).
   */
  async seedOrder(opts: {
    userId: number;
    branchId: number;
    status?: string;
    service?: 'STANDARD' | 'EXPRESS';
    paymentStatus?: 'PENDING' | 'COLLECTED';
    lines: {
      productId: number;
      batchId: number;
      inventoryId: number;
      quantity: number;
      unitPrice?: number;
    }[];
    withDelivery?: boolean;
    deliveryStatus?: string;
    totalAmount?: number;
    addressSnapshot?: Record<string, unknown>;
  }) {
    const subtotal = opts.lines.reduce(
      (sum, line) => sum + (line.unitPrice ?? 50) * line.quantity,
      0,
    );
    const deliveryFee = 25;
    const totalAmount = opts.totalAmount ?? subtotal + deliveryFee;
    const now = new Date();

    const order = await this.prisma.order.create({
      data: {
        orderNumber: `ORD-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
        userId: opts.userId,
        branchId: opts.branchId,
        status: (opts.status ?? 'READY_FOR_DELIVERY') as never,
        service: (opts.service ?? 'STANDARD') as never,
        paymentMethod: 'CASH_ON_DELIVERY',
        paymentStatus: (opts.paymentStatus ?? 'PENDING') as never,
        subtotal,
        deliveryFee,
        discountAmount: 0,
        totalAmount,
        estimatedMinMinutes: 30,
        estimatedMaxMinutes: 60,
        prepareFromAt: now,
        prepareByAt: new Date(now.getTime() + 30 * 60_000),
        recipientName: 'Recipient',
        recipientPhone: '+201000000999',
        addressSnapshot: (opts.addressSnapshot ?? {
          zone: { governorate: 'Menoufia', city: 'Shebin', name: 'Zone' },
          street: 'Test Street',
          buildingNumber: '1',
        }) as never,
        idempotencyKey: `seed-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
        requestHash: 'seed',
      },
    });

    for (const line of opts.lines) {
      const orderItem = await this.prisma.orderItem.create({
        data: {
          orderId: order.id,
          productId: line.productId,
          productNameSnapshot: 'Seeded product',
          quantity: line.quantity,
          unitPrice: line.unitPrice ?? 50,
          totalPrice: (line.unitPrice ?? 50) * line.quantity,
        },
      });

      await this.prisma.orderItemAllocation.create({
        data: {
          orderItemId: orderItem.id,
          inventoryId: line.inventoryId,
          quantity: line.quantity,
          status: 'RESERVED',
        },
      });

      await this.prisma.inventory.update({
        where: { id: line.inventoryId },
        data: { reservedQuantity: { increment: line.quantity } },
      });
    }

    if (opts.withDelivery ?? true) {
      await this.prisma.delivery.create({
        data: {
          orderId: order.id,
          status: (opts.deliveryStatus ?? 'WAITING_DRIVER') as never,
        },
      });
    }

    return this.prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: {
        items: { include: { allocations: true } },
        delivery: true,
      },
    });
  }
}

export async function createHarness() {
  const harness = new Harness();
  await harness.init();
  return harness;
}
