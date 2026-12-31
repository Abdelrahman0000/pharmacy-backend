import { ForbiddenException } from '@nestjs/common';

import { ROLE_NAMES } from '../auth/role-names.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { StaffActor } from './staff.types.js';

export const BRANCH_MANAGER_JOB_TITLE = 'BRANCH_MANAGER';

export const BRANCH_MANAGER_MANAGEMENT_ROLES: readonly string[] = [
  ROLE_NAMES.COMPANY_OWNER,
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
];

export const EMPLOYEE_MANAGEMENT_ROLES: readonly string[] = [
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
  ROLE_NAMES.BRANCH_MANAGER,
  ROLE_NAMES.COMPANY_OWNER,
];

export const UNAASSIGNABLE_ROLES: readonly string[] = [
  ROLE_NAMES.COMPANY_OWNER,
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
];

export async function loadStaffActor(
  prisma: PrismaService,
  userId: number,
): Promise<StaffActor> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      isActive: true,
      role: {
        select: {
          name: true,
          isActive: true,
        },
      },
      branches: {
        where: {
          endedAt: null,
          branch: {
            isActive: true,
          },
        },
        select: {
          branchId: true,
        },
      },
    },
  });

  if (!user || !user.isActive || !user.role.isActive) {
    throw new ForbiddenException('User is inactive or unavailable');
  }

  return {
    id: user.id,
    role: user.role.name,
    branchIds: user.branches.map((branch) => branch.branchId),
  };
}
