import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { createClient } from './support/database.js';
import { httpFor } from './support/orders.js';

const prisma = createClient();

let ctx: TestApplication;
let http: ReturnType<typeof httpFor>;

beforeAll(async () => {
  ctx = await createTestApplication();
  http = httpFor(ctx.app);
});

afterAll(async () => {
  await ctx.close();
  await prisma.$disconnect();
});

describe('E2E smoke', () => {
  it('serves the root welcome message', async () => {
    const response = await http.get('/').expect(200);

    expect(response.text).toBe('Welcome to our Pharmacy!');
  });

  it('rejects unauthenticated access to a protected route', async () => {
    await http.get('/orders').expect(401);
    await http.get('/users/me').expect(401);
    await http.get('/cart').expect(401);
  });

  it('rejects a malformed bearer token', async () => {
    await http.get('/orders').set('Authorization', 'Bearer not-a-jwt').expect(401);
  });

  it('returns 404 for an unknown route', async () => {
    await http.get('/definitely-not-a-route').expect(404);
  });

  it('validates request bodies with a 400 before reaching the database', async () => {
    const response = await http.post('/auth/login').send({ email: 'not-an-email' });

    expect(response.status).toBe(400);
  });
});
