import request from 'supertest';
import type { INestApplication } from '@nestjs/common';

import { bearer } from './auth.js';
import type { CustomerFixture, StockFixture } from './fixtures.js';
import { uniqueSuffix } from '../../integration/support/factories.js';

export function httpFor(app: INestApplication) {
  return request(app.getHttpServer());
}

export type PlacedOrder = {
  id: number;
  orderNumber: string;
  status: string;
  branchId: number;
  totalAmount: string;
  items: { id: number; productId: number; quantity: number; allocations: { id: number }[] }[];
};

export type PlaceOrderOptions = {
  service?: 'STANDARD' | 'EXPRESS';
  quantity?: number;
  idempotencyKey?: string;
  expectStatus?: number;
};

export async function placeOrder(
  app: INestApplication,
  setup: { branchId: number; customer: CustomerFixture; stock: StockFixture },
  options: PlaceOrderOptions = {},
): Promise<PlacedOrder> {
  const http = httpFor(app);
  const quantity = options.quantity ?? 1;

  await http
    .post('/cart/items')
    .set(bearer(setup.customer.token))
    .send({
      branchId: setup.branchId,
      productId: setup.stock.productId,
      quantity,
    })
    .expect(201);

  const response = await http
    .post('/checkout')
    .set(bearer(setup.customer.token))
    .set('idempotency-key', options.idempotencyKey ?? `key-${uniqueSuffix()}`)
    .send({
      addressId: setup.customer.addressId,
      service: options.service ?? 'STANDARD',
      recipientName: 'E2E Recipient',
      recipientPhone: '+201000000000',
    });

  const expected = options.expectStatus ?? 201;

  if (response.status !== expected) {
    throw new Error(
      `checkout expected ${expected} but returned ${response.status}: ${JSON.stringify(response.body)}`,
    );
  }

  return response.body as PlacedOrder;
}
