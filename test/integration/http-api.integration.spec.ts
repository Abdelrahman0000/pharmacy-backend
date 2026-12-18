import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import argon2 from 'argon2';

import { AppModule } from '../../src/app.module.js';
import { createClient, grantPermissions, truncateAll } from './support/database.js';
import {
  assignBranch,
  createBranch,
  createRole,
  createUser,
  uniqueSuffix,
} from './support/factories.js';

const prisma = createClient();

let app: INestApplication;
let jwt: JwtService;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

  app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.init();

  jwt = new JwtService({ secret: process.env.JWT_SECRET });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
});

function tokenFor(user: { id: number; email: string; roleId: number }) {
  return jwt.sign({ sub: user.id, email: user.email, roleId: user.roleId });
}

async function seedCustomer() {
  const role = await createRole(prisma, 'CUSTOMER');
  const user = await createUser(prisma, role.id, { isEmailVerified: true });
  return { role, user };
}

async function seedEmployee(permissions: string[] = []) {
  const role = await createRole(prisma, 'EMPLOYEE');
  const user = await createUser(prisma, role.id, { isEmailVerified: true });
  const branch = await createBranch(prisma);
  await assignBranch(prisma, user.id, branch.id);

  if (permissions.length > 0) {
    await grantPermissions(prisma, role.id, permissions);
  }

  return { role, user, branch };
}

describe('HTTP: public surface', () => {
  it('serves the welcome message', async () => {
    const response = await request(app.getHttpServer()).get('/').expect(200);

    expect(response.text).toBe('Welcome to our Pharmacy!');
  });

  it('returns 404 for an unknown route', async () => {
    await request(app.getHttpServer()).get('/does-not-exist').expect(404);
  });

  it('lists public products without a token', async () => {
    const response = await request(app.getHttpServer()).get('/products').expect(200);

    expect(Array.isArray(response.body)).toBe(true);
  });
});

describe('HTTP: authentication', () => {
  it('rejects registration with a non-whitelisted field', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        name: 'Test User',
        email: `user-${uniqueSuffix()}@example.com`,
        password: 'Password123!',
        phone: '+201000000000',
        isAdmin: true,
      })
      .expect(400);

    expect(response.body.message).toEqual(
      expect.arrayContaining([expect.stringContaining('isAdmin')]),
    );
  });

  it('rejects registration that still sends the removed address field', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        name: 'Test User',
        email: `user-${uniqueSuffix()}@example.com`,
        password: 'Password123!',
        phone: '+201000000000',
        address: 'Cairo',
      })
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('address');
  });

  it('rejects registration with a short password', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        name: 'Test User',
        email: `user-${uniqueSuffix()}@example.com`,
        password: 'short',
        phone: '+201000000000',
      })
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('password');
  });

  it('rejects login with a malformed body', async () => {
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'not-an-email' })
      .expect(400);
  });

  it('rejects a wrong password with a generic message', async () => {
    const { user } = await seedCustomer();
    await prisma.user.update({
      where: { id: user.id },
      data: { password: await argon2.hash('Correct123!') },
    });

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: 'Wrong123!' })
      .expect(400);

    expect(response.body.message).toBe('Invalid email or password');
  });

  it('does not reveal whether an unknown email exists', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: `ghost-${uniqueSuffix()}@example.com`, password: 'Wrong123!' })
      .expect(400);

    expect(response.body.message).toBe('Invalid email or password');
  });

  it('returns a token for valid credentials', async () => {
    const { user } = await seedCustomer();
    await prisma.user.update({
      where: { id: user.id },
      data: { password: await argon2.hash('Correct123!'), isEmailVerified: true },
    });

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: 'Correct123!' })
      .expect(201);

    expect(typeof (response.body.accessToken ?? response.body.access_token)).toBe('string');
  });

  it('refuses an unverified account', async () => {
    const { user } = await seedCustomer();
    await prisma.user.update({
      where: { id: user.id },
      data: { password: await argon2.hash('Correct123!'), isEmailVerified: false },
    });

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: 'Correct123!' })
      .expect(400);

    expect(response.body.message).toBe('Email is not verified');
  });

  it('refuses a deactivated account', async () => {
    const { user } = await seedCustomer();
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: await argon2.hash('Correct123!'),
        isEmailVerified: true,
        isActive: false,
      },
    });

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: 'Correct123!' })
      .expect(400);

    expect(response.body.message).toBe('Account is deactivated');
  });

  it('rejects a request with no token on a protected route', async () => {
    await request(app.getHttpServer()).get('/cart').expect(401);
  });

  it('rejects a request with a forged token', async () => {
    const forged = new JwtService({ secret: 'not-the-real-secret' }).sign({ sub: 1 });

    await request(app.getHttpServer())
      .get('/cart')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401);
  });

  it('rejects a token whose user no longer exists', async () => {
    const token = jwt.sign({ sub: 999999, email: 'ghost@example.com', roleId: 1 });

    await request(app.getHttpServer())
      .get('/cart')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });

  it('rejects a token belonging to a deactivated user', async () => {
    const { user } = await seedCustomer();
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });

    await request(app.getHttpServer())
      .get('/cart')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(401);
  });
});

describe('HTTP: authorization', () => {
  it('forbids a customer from listing orders', async () => {
    const { user } = await seedCustomer();

    await request(app.getHttpServer())
      .get('/orders')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(403);
  });

  it('forbids an employee without the permission from listing orders', async () => {
    const { user } = await seedEmployee();

    await request(app.getHttpServer())
      .get('/orders')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(403);
  });

  it('allows an employee holding VIEW_ORDERS', async () => {
    const { user } = await seedEmployee(['VIEW_ORDERS']);

    const response = await request(app.getHttpServer())
      .get('/orders')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(200);

    expect(response.body).toHaveProperty('data');
  });

  it('forbids a customer from creating a branch', async () => {
    const { user } = await seedCustomer();

    await request(app.getHttpServer())
      .post('/branches')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .send({ name: `Branch ${uniqueSuffix()}`, address: 'Somewhere' })
      .expect(403);
  });

  it('lets the owner create a branch', async () => {
    const role = await createRole(prisma, 'COMPANY_OWNER');
    const owner = await createUser(prisma, role.id);
    await grantPermissions(prisma, role.id, ['MANAGE_BRANCHES']);

    const response = await request(app.getHttpServer())
      .post('/branches')
      .set('Authorization', `Bearer ${tokenFor(owner)}`)
      .send({ name: `Branch ${uniqueSuffix()}`, address: 'Somewhere' })
      .expect(201);

    expect(response.body.name).toContain('Branch');
  });
});

describe('HTTP: customer flows', () => {
  it('returns an empty cart for a customer without items', async () => {
    const { user } = await seedCustomer();

    const response = await request(app.getHttpServer())
      .get('/cart')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(200);

    expect(response.body.items).toBeUndefined();
  });

  it('rejects adding an item with an invalid body', async () => {
    const { user } = await seedCustomer();

    await request(app.getHttpServer())
      .post('/cart/items')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .send({ branchId: 'not-a-number' })
      .expect(400);
  });

  it('rejects checkout without an Idempotency-Key header', async () => {
    const { user } = await seedCustomer();

    const response = await request(app.getHttpServer())
      .post('/checkout')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .send({
        addressId: 1,
        service: 'STANDARD',
        recipientName: 'Recipient',
        recipientPhone: '+201000000000',
      })
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('Idempotency-Key');
  });

  it('rejects checkout with an unsupported service before touching stock', async () => {
    const { user } = await seedCustomer();

    await request(app.getHttpServer())
      .post('/checkout')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .set('Idempotency-Key', `key-${uniqueSuffix()}`)
      .send({
        addressId: 1,
        service: 'SUPER_EXPRESS',
        recipientName: 'Recipient',
        recipientPhone: '+201000000000',
      })
      .expect(400);
  });

  it('returns the caller profile', async () => {
    const { user } = await seedCustomer();

    const response = await request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', `Bearer ${tokenFor(user)}`)
      .expect(200);

    expect(response.body.id).toBe(user.id);
  });
});
