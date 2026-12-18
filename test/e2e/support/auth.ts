import type { PrismaClient } from '../../../src/generated/prisma/client.js';
import { JwtService } from '@nestjs/jwt';
import type { JwtSignOptions } from '@nestjs/jwt';
import argon2 from 'argon2';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';

import { createUser, uniqueSuffix } from '../../integration/support/factories.js';

export const DEFAULT_PASSWORD = 'Password123!';

let cachedJwt: JwtService | undefined;

function jwt(): JwtService {
  if (!cachedJwt) {
    const secret = process.env.JWT_SECRET;

    if (!secret) {
      throw new Error('JWT_SECRET must be set before signing test tokens');
    }

    cachedJwt = new JwtService({ secret });
  }

  return cachedJwt;
}

export type TestUser = {
  id: number;
  email: string;
  roleId: number;
  roleName: string;
  password: string;
  token: string;
};

export async function createTestUser(
  prisma: PrismaClient,
  roleName: string,
  overrides: {
    isActive?: boolean;
    isEmailVerified?: boolean;
    roleIsActive?: boolean;
    email?: string;
    password?: string;
  } = {},
): Promise<TestUser> {
  const role = await prisma.role.upsert({
    where: { name: roleName },
    create: { name: roleName, isActive: overrides.roleIsActive ?? true },
    update: { isActive: overrides.roleIsActive ?? true },
    select: { id: true },
  });
  const email = overrides.email ?? `${roleName.toLowerCase()}-${uniqueSuffix()}@example.com`;
  const password = overrides.password ?? DEFAULT_PASSWORD;

  const user = await createUser(prisma, role.id, {
    email,
    password: await argon2.hash(password),
    isActive: overrides.isActive ?? true,
    isEmailVerified: overrides.isEmailVerified ?? true,
  });

  return {
    id: user.id,
    email,
    roleId: role.id,
    roleName,
    password,
    token: signTokenFor(user.id),
  };
}

export function signTokenFor(
  userId: number,
  expiresIn?: JwtSignOptions['expiresIn'],
): string {
  return jwt().sign({ sub: userId }, expiresIn ? { expiresIn } : undefined);
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export function login(
  app: INestApplication,
  email: string,
  password: string,
): request.Test {
  return request(app.getHttpServer()).post('/auth/login').send({ email, password });
}
