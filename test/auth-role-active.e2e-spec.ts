import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';

import { SuppliersController } from '../src/suppliers/suppliers.controller.js';
import { SuppliersService } from '../src/suppliers/suppliers.service.js';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard.js';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard.js';
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const JWT_SECRET = 'auth-role-active-e2e-secret';

describe.skipIf(!DATABASE_URL)('Auth - inactive role (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let roleId: number;
  let userId: number;

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [SuppliersController],
      providers: [
        SuppliersService,
        JwtAuthGuard,
        PermissionsGuard,
        JwtStrategy,
        PrismaService,
        { provide: ConfigService, useValue: { getOrThrow: () => JWT_SECRET } },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    prisma = moduleFixture.get(PrismaService);
    jwtService = new JwtService({ secret: JWT_SECRET });

    await prisma.purchaseItem.deleteMany();
    await prisma.purchase.deleteMany();
    await prisma.stockRequest.deleteMany();
    await prisma.stockMovement.deleteMany();
    await prisma.inventory.deleteMany();
    await prisma.batch.deleteMany();
    await prisma.branchProduct.deleteMany();
    await prisma.product.deleteMany();
    await prisma.supplier.deleteMany();
    await prisma.userBranch.deleteMany();
    await prisma.user.deleteMany();
    await prisma.rolePermission.deleteMany();
    await prisma.permission.deleteMany();
    await prisma.role.deleteMany();
    await prisma.branch.deleteMany();

    const role = await prisma.role.create({ data: { name: 'EMPLOYEE' } });
    roleId = role.id;

    const permission = await prisma.permission.create({
      data: { code: 'VIEW_SUPPLIERS', name: 'VIEW_SUPPLIERS' },
    });

    await prisma.rolePermission.create({
      data: { roleId: role.id, permissionId: permission.id },
    });

    const user = await prisma.user.create({
      data: {
        name: 'employee',
        email: 'employee@example.com',
        phone: '01000000001',
        password: 'not-used-in-tests',
        isActive: true,
        isEmailVerified: true,
        roleId: role.id,
      },
    });

    userId = user.id;
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  const getSuppliers = () =>
    request(app.getHttpServer())
      .get('/suppliers')
      .set('Authorization', `Bearer ${jwtService.sign({ sub: userId, tokenVersion: 0 })}`);

  it('rejects a token whose role is inactive', async () => {
    await prisma.role.update({
      where: { id: roleId },
      data: { isActive: false },
    });

    const response = await getSuppliers();

    expect(response.status).toBe(401);
  });

  it('accepts a token whose role is active', async () => {
    await prisma.role.update({
      where: { id: roleId },
      data: { isActive: true },
    });

    const response = await getSuppliers();

    expect(response.status).toBe(200);
  });
});
