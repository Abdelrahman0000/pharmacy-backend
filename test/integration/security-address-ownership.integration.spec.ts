import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { DeliveryService } from '../../src/delivery/delivery.service.js';
import type { EmailService } from '../../src/email/email.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { NotificationsService } from '../../src/notifications/notifications.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  createAddress,
  createRole,
  createUser,
  createZone,
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;

let app: INestApplication;
let jwt: JwtService;

type Fixture = {
  customerA: { id: number; email: string; roleId: number };
  customerB: { id: number; email: string; roleId: number };
  activeZoneId: number;
  inactiveZoneId: number;
  addressA: number;
  addressB: number;
};

let fixture: Fixture;

function addressPayload(
  zoneId: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    zoneId,
    label: 'HOME',
    street: 'Tahrir',
    buildingNumber: '10',
    floor: '2',
    apartment: '4',
    latitude: 30.0444196,
    longitude: 31.2357116,
    ...overrides,
  };
}

function tokenFor(user: { id: number; email: string; roleId: number }) {
  return jwt.sign({ sub: user.id, email: user.email, roleId: user.roleId });
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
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

  const role = await createRole(prisma, 'CUSTOMER');
  const userA = await createUser(prisma, role.id, { isEmailVerified: true });
  const userB = await createUser(prisma, role.id, { isEmailVerified: true });
  const activeZone = await createZone(prisma, true);
  const inactiveZone = await createZone(prisma, false);
  const addressA = await createAddress(prisma, userA.id, activeZone.id);
  const addressB = await createAddress(prisma, userB.id, activeZone.id);

  fixture = {
    customerA: { id: userA.id, email: userA.email, roleId: role.id },
    customerB: { id: userB.id, email: userB.email, roleId: role.id },
    activeZoneId: activeZone.id,
    inactiveZoneId: inactiveZone.id,
    addressA: addressA.id,
    addressB: addressB.id,
  };
});

describe('HTTP: customer address ownership', () => {
  it('creates an address for the authenticated customer', async () => {
    const response = await request(app.getHttpServer())
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send(addressPayload(fixture.activeZoneId, { isPrimary: true }))
      .expect(201);

    expect(response.body.userId).toBe(fixture.customerA.id);
    expect(response.body.zoneId).toBe(fixture.activeZoneId);
    expect(response.body.street).toBe('Tahrir');

    const stored = await prisma.userAddress.findUniqueOrThrow({
      where: { id: response.body.id },
    });
    expect(stored.userId).toBe(fixture.customerA.id);
  });

  it('rejects a body that tries to inject another userId', async () => {
    await request(app.getHttpServer())
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send(
        addressPayload(fixture.activeZoneId, { userId: fixture.customerB.id }),
      )
      .expect(400);

    expect(
      await prisma.userAddress.count({
        where: { userId: fixture.customerB.id },
      }),
    ).toBe(1);
  });

  it('rejects an unknown zone', async () => {
    await request(app.getHttpServer())
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send(addressPayload(999_999))
      .expect(404);
  });

  it('rejects an inactive zone', async () => {
    await request(app.getHttpServer())
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send(addressPayload(fixture.inactiveZoneId))
      .expect(400);
  });

  it('rejects an unauthenticated request', async () => {
    await request(app.getHttpServer())
      .post('/delivery/addresses')
      .send(addressPayload(fixture.activeZoneId))
      .expect(401);
  });

  it('lists only the authenticated customer addresses', async () => {
    await request(app.getHttpServer())
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send(addressPayload(fixture.activeZoneId))
      .expect(201);

    const listedA = await request(app.getHttpServer())
      .get('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .expect(200);

    const listedB = await request(app.getHttpServer())
      .get('/delivery/addresses')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerB)}`)
      .expect(200);

    expect(listedA.body).toHaveLength(2);
    expect(
      listedA.body.every(
        (address: { userId: number }) =>
          address.userId === fixture.customerA.id,
      ),
    ).toBe(true);
    expect(listedB.body).toHaveLength(1);
    expect(listedB.body[0].id).toBe(fixture.addressB);
    expect(listedB.body[0].userId).toBe(fixture.customerB.id);
  });

  it('refuses to update an address owned by another customer', async () => {
    await request(app.getHttpServer())
      .patch(`/delivery/addresses/${fixture.addressB}`)
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send({ street: 'Hijacked' })
      .expect(404);

    const stored = await prisma.userAddress.findUniqueOrThrow({
      where: { id: fixture.addressB },
    });
    expect(stored.street).toBe('Tahrir');
    expect(stored.userId).toBe(fixture.customerB.id);
  });

  it('refuses to delete an address owned by another customer', async () => {
    await request(app.getHttpServer())
      .delete(`/delivery/addresses/${fixture.addressB}`)
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .expect(404);

    expect(
      await prisma.userAddress.count({ where: { id: fixture.addressB } }),
    ).toBe(1);
  });

  it('rejects a body that tries to move an address to another userId', async () => {
    await request(app.getHttpServer())
      .patch(`/delivery/addresses/${fixture.addressA}`)
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send({ userId: fixture.customerB.id })
      .expect(400);

    const stored = await prisma.userAddress.findUniqueOrThrow({
      where: { id: fixture.addressA },
    });
    expect(stored.userId).toBe(fixture.customerA.id);
  });

  it('rejects an unknown address on update', async () => {
    await request(app.getHttpServer())
      .patch('/delivery/addresses/999999')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send({ street: 'Nowhere' })
      .expect(404);
  });

  it('rejects an unknown address on delete', async () => {
    await request(app.getHttpServer())
      .delete('/delivery/addresses/999999')
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .expect(404);
  });

  it('rejects an inactive zone on update', async () => {
    await request(app.getHttpServer())
      .patch(`/delivery/addresses/${fixture.addressA}`)
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send({ zoneId: fixture.inactiveZoneId })
      .expect(400);

    const stored = await prisma.userAddress.findUniqueOrThrow({
      where: { id: fixture.addressA },
    });
    expect(stored.zoneId).toBe(fixture.activeZoneId);
  });

  it('updates an address owned by the caller', async () => {
    const response = await request(app.getHttpServer())
      .patch(`/delivery/addresses/${fixture.addressA}`)
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .send({ street: 'Corniche', landmark: 'Near the bridge' })
      .expect(200);

    expect(response.body.street).toBe('Corniche');
    expect(response.body.landmark).toBe('Near the bridge');
    expect(response.body.userId).toBe(fixture.customerA.id);
  });

  it('deletes an address owned by the caller', async () => {
    await request(app.getHttpServer())
      .delete(`/delivery/addresses/${fixture.addressA}`)
      .set('Authorization', `Bearer ${tokenFor(fixture.customerA)}`)
      .expect(200);

    expect(
      await prisma.userAddress.count({ where: { id: fixture.addressA } }),
    ).toBe(0);
  });
});

describe('DeliveryService address primary rules', () => {
  const inventory = new InventoryService(client);
  const notifications = new NotificationsService(client);
  const email = {
    sendDeliveryOtpEmail: async () => undefined,
  } as unknown as EmailService;
  const config = new ConfigService({
    DELIVERY_OTP_SECRET: process.env.DELIVERY_OTP_SECRET,
  });
  const delivery = new DeliveryService(
    client,
    inventory,
    email,
    config,
    notifications,
  );

  it('keeps a single primary address when a new primary is created', async () => {
    const created = await delivery.createAddress(
      fixture.customerA.id,
      addressPayload(fixture.activeZoneId, { isPrimary: true }) as never,
    );

    const primaries = await prisma.userAddress.findMany({
      where: { userId: fixture.customerA.id, isPrimary: true },
    });

    expect(created.isPrimary).toBe(true);
    expect(primaries).toHaveLength(1);
    expect(primaries[0].id).toBe(created.id);
  });

  it('makes the first address primary without an explicit flag', async () => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { name: 'CUSTOMER' },
    });
    const freshCustomer = await createUser(prisma, role.id);

    const created = await delivery.createAddress(freshCustomer.id, {
      zoneId: fixture.activeZoneId,
      street: 'First',
      buildingNumber: '1',
      latitude: 30.1,
      longitude: 31.2,
    } as never);

    expect(created.isPrimary).toBe(true);
  });

  it('does not make a later address primary unless asked', async () => {
    const created = await delivery.createAddress(fixture.customerB.id, {
      zoneId: fixture.activeZoneId,
      street: 'Second',
      buildingNumber: '2',
      latitude: 30.1,
      longitude: 31.2,
    } as never);

    const primaries = await prisma.userAddress.findMany({
      where: { userId: fixture.customerB.id, isPrimary: true },
    });

    expect(created.isPrimary).toBe(false);
    expect(primaries).toHaveLength(1);
    expect(primaries[0].id).toBe(fixture.addressB);
  });

  it('promotes the newest remaining address when the primary is deleted', async () => {
    const created = await delivery.createAddress(fixture.customerA.id, {
      zoneId: fixture.activeZoneId,
      street: 'Second',
      buildingNumber: '2',
      latitude: 30.1,
      longitude: 31.2,
    } as never);

    await delivery.deleteAddress(fixture.customerA.id, fixture.addressA);

    const remaining = await prisma.userAddress.findMany({
      where: { userId: fixture.customerA.id },
    });

    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe(created.id);
    expect(remaining[0].isPrimary).toBe(true);
  });

  it('refuses to unset the only primary address', async () => {
    await expect(
      delivery.updateAddress(fixture.customerB.id, fixture.addressB, {
        isPrimary: false,
      } as never),
    ).rejects.toThrow('You must have at least one primary address');
  });
});
