import { INestApplication, Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PrismaService } from '../../src/prisma/prisma.service.js';

const JWT_SECRET = 'auth-guards-e2e-secret';
const FORBIDDEN_MESSAGE = 'You do not have permission to access this resource';

process.env.JWT_SECRET = JWT_SECRET;
process.env.JWT_EXPIRES_IN = '1h';
process.env.RESEND_API_KEY = 're_auth_guards_e2e';
process.env.FRONTEND_URL = 'http://localhost:3000';

export type ProtectedRoute = {
  module: Type<unknown>;
  path: string;
  permission: string;
};

/**
 * Boots one feature module on its own, without a database, and checks that the
 * guards on its controller run: a request with no token gets 401, and a
 * signed-in user whose role does not carry the route permission gets 403.
 *
 * The module is built alone on purpose. If it does not import AuthModule, the
 * JWT strategy is never registered and the request fails instead of returning
 * 401, so the test catches a module that loses the import.
 */
export function describeAuthGuards(title: string, route: ProtectedRoute) {
  describe(title, () => {
    let app: INestApplication<App>;
    let jwtService: JwtService;

    const prisma = {
      user: { findUnique: vi.fn() },
      rolePermission: { findMany: vi.fn() },
    };

    beforeEach(async () => {
      prisma.user.findUnique.mockReset();
      prisma.rolePermission.findMany.mockReset();

      const moduleFixture = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
          route.module,
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(prisma)
        .compile();

      app = moduleFixture.createNestApplication();
      await app.init();

      jwtService = new JwtService({ secret: JWT_SECRET });
    });

    afterEach(async () => {
      await app.close();
    });

    it('rejects a request with no token with 401', async () => {
      const response = await request(app.getHttpServer()).get(route.path);

      expect(response.status).toBe(401);
      expect(response.body.message).toBe('Unauthorized');
    });

    it(`rejects a role without ${route.permission} with 403`, async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 1,
        isActive: true,
        roleId: 1,
        tokenVersion: 0,
        role: { isActive: true },
        branches: [],
      });
      prisma.rolePermission.findMany.mockResolvedValue([]);

      const token = jwtService.sign({ sub: 1, tokenVersion: 0 });

      const response = await request(app.getHttpServer())
        .get(route.path)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(FORBIDDEN_MESSAGE);
    });
  });
}
