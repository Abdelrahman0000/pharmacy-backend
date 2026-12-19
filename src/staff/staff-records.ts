import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { ROLE_NAMES } from '../auth/role-names.js';
import { Prisma } from '../generated/prisma/client.js';
import { UNAASSIGNABLE_ROLES } from './staff-access.js';
import type { StaffActor } from './staff.types.js';

export type LockedBranch = {
  id: number;
  name: string;
  isActive: boolean;
};

export type AssignableUser = {
  id: number;
  name: string;
  email: string;
  isActive: boolean;
  isEmailVerified: boolean;
  role: {
    id: number;
    name: string;
  };
  branches: {
    id: number;
    branchId: number;
    branch: {
      name: string;
    };
  }[];
  jobTitles: {
    id: number;
    jobTitleId: number;
  }[];
};

export async function lockBranchRows(
  tx: Prisma.TransactionClient,
  branchIds: number[],
): Promise<Map<number, LockedBranch>> {
  const ordered = [...new Set(branchIds)].sort((left, right) => left - right);
  const locked = new Map<number, LockedBranch>();

  for (const branchId of ordered) {
    const rows = await tx.$queryRaw<LockedBranch[]>`
      SELECT id, name, "isActive" FROM "Branch" WHERE id = ${branchId} FOR UPDATE
    `;

    const branch = rows[0];

    if (branch) {
      locked.set(branch.id, branch);
    }
  }

  return locked;
}

export function requireActiveBranch(
  branches: Map<number, LockedBranch>,
  branchId: number,
): LockedBranch {
  const branch = branches.get(branchId);

  if (!branch) {
    throw new NotFoundException(`Branch with id ${branchId} not found`);
  }

  if (!branch.isActive) {
    throw new BadRequestException(`Branch with id ${branchId} is not active`);
  }

  return branch;
}

export async function lockUserRow(
  tx: Prisma.TransactionClient,
  userId: number,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}

export async function lockUserRows(
  tx: Prisma.TransactionClient,
  userIds: number[],
): Promise<void> {
  const ordered = [...new Set(userIds)].sort((left, right) => left - right);

  for (const userId of ordered) {
    await lockUserRow(tx, userId);
  }
}

export async function lockActiveStaffAssignments(
  tx: Prisma.TransactionClient,
  userIds: number[],
): Promise<void> {
  const ordered = [...new Set(userIds)].sort((left, right) => left - right);

  for (const userId of ordered) {
    await tx.$queryRaw`
      SELECT id FROM "UserBranch" WHERE "userId" = ${userId} AND "endedAt" IS NULL FOR UPDATE
    `;
  }
}

export type StaffActorLock = {
  actor: StaffActor;
  branches: Map<number, LockedBranch>;
};

async function readActiveAssignmentBranchIds(
  tx: Prisma.TransactionClient,
  userId: number,
): Promise<number[]> {
  const rows = await tx.$queryRaw<{ branchId: number }[]>`
    SELECT "branchId" FROM "UserBranch"
    WHERE "userId" = ${userId} AND "endedAt" IS NULL
    ORDER BY "branchId"
  `;

  return rows.map((row) => row.branchId);
}

export async function loadLockedStaffActor(
  tx: Prisma.TransactionClient,
  actorId: number,
  assignmentBranchIds: number[],
  branches: Map<number, LockedBranch>,
): Promise<StaffActor> {
  const rows = await tx.$queryRaw<
    {
      id: number;
      isActive: boolean;
      roleName: string;
      roleIsActive: boolean;
    }[]
  >`
    SELECT u.id, u."isActive", r.name AS "roleName", r."isActive" AS "roleIsActive"
    FROM "User" u
    JOIN "Role" r ON r.id = u."roleId"
    WHERE u.id = ${actorId}
  `;

  const actor = rows[0];

  if (!actor || !actor.isActive || !actor.roleIsActive) {
    throw new ForbiddenException('User is inactive or unavailable');
  }

  return {
    id: actor.id,
    role: actor.roleName,
    branchIds: assignmentBranchIds.filter(
      (branchId) => branches.get(branchId)?.isActive === true,
    ),
  };
}

export async function lockStaffActor(
  tx: Prisma.TransactionClient,
  actorId: number,
  relatedUserIds: number[] = [],
  branchIds: number[] = [],
): Promise<StaffActorLock> {
  const userIds = [actorId, ...relatedUserIds];

  await lockUserRows(tx, userIds);
  await lockActiveStaffAssignments(tx, userIds);

  const assignmentBranchIds = await readActiveAssignmentBranchIds(tx, actorId);
  const branches = await lockBranchRows(tx, [
    ...assignmentBranchIds,
    ...branchIds,
  ]);
  const actor = await loadLockedStaffActor(
    tx,
    actorId,
    assignmentBranchIds,
    branches,
  );

  return { actor, branches };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function lockAndLoadAssignableUser(
  tx: Prisma.TransactionClient,
  email: string,
  actorId: number,
): Promise<AssignableUser> {
  const normalizedEmail = normalizeEmail(email);

  const match = await tx.user.findFirst({
    where: { email: { equals: normalizedEmail, mode: 'insensitive' } },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  if (!match) {
    throw new NotFoundException(
      `No account exists for ${normalizedEmail}. Register it through POST /auth/register first, then appoint it.`,
    );
  }

  await lockUserRows(tx, [actorId, match.id]);
  await lockActiveStaffAssignments(tx, [actorId, match.id]);

  const user = await tx.user.findUnique({
    where: { id: match.id },
    select: {
      id: true,
      name: true,
      email: true,
      isActive: true,
      isEmailVerified: true,
      role: {
        select: {
          id: true,
          name: true,
        },
      },
      branches: {
        where: { endedAt: null },
        select: {
          id: true,
          branchId: true,
          branch: {
            select: {
              name: true,
            },
          },
        },
      },
      jobTitles: {
        where: { endedAt: null },
        select: {
          id: true,
          jobTitleId: true,
        },
      },
    },
  });

  if (!user) {
    throw new NotFoundException(
      `No account exists for ${normalizedEmail}. Register it through POST /auth/register first, then appoint it.`,
    );
  }

  if (normalizeEmail(user.email) !== normalizedEmail) {
    throw new ConflictException(
      'The account email changed while the appointment was being prepared. Retry with the current email.',
    );
  }

  if (!user.isEmailVerified) {
    throw new ConflictException(
      `The account for ${normalizedEmail} has not verified its email address. Verify the email first, then appoint the account.`,
    );
  }

  if (!user.isActive) {
    throw new BadRequestException('User is inactive');
  }

  if (user.id === actorId) {
    throw new ForbiddenException(
      'You cannot change your own role assignment through this endpoint',
    );
  }

  if (UNAASSIGNABLE_ROLES.includes(user.role.name)) {
    throw new ForbiddenException(
      'A user holding a management role cannot be assigned through this endpoint',
    );
  }

  return user;
}

export async function findActiveManagerOnBranch(
  tx: Prisma.TransactionClient,
  branchId: number,
  excludedUserId: number,
): Promise<{ id: number; name: string } | null> {
  return tx.user.findFirst({
    where: {
      id: { not: excludedUserId },
      isActive: true,
      role: {
        name: ROLE_NAMES.BRANCH_MANAGER,
      },
      branches: {
        some: {
          branchId,
          endedAt: null,
        },
      },
    },
    select: {
      id: true,
      name: true,
    },
  });
}

export async function resolveRole(
  tx: Prisma.TransactionClient,
  name: string,
): Promise<{ id: number }> {
  const role = await tx.role.findUnique({
    where: { name },
    select: { id: true, isActive: true },
  });

  if (!role || !role.isActive) {
    throw new BadRequestException(`The ${name} role is not configured or inactive`);
  }

  return { id: role.id };
}

export async function assertPhoneAvailable(
  tx: Prisma.TransactionClient,
  phone: string,
  excludedUserId: number,
): Promise<void> {
  const existing = await tx.user.findFirst({
    where: { phone, id: { not: excludedUserId } },
    select: { id: true },
  });

  if (existing) {
    throw new ConflictException('User with this phone number already exists');
  }
}
