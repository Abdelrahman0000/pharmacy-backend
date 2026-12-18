import { Prisma } from '../generated/prisma/client.js';

export const STAFF_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  isActive: true,
  isEmailVerified: true,
  role: {
    select: {
      name: true,
    },
  },
  branches: {
    where: { endedAt: null },
    select: {
      id: true,
      branchId: true,
      startedAt: true,
      isOnDuty: true,
      branch: {
        select: {
          name: true,
          isActive: true,
        },
      },
    },
    orderBy: { startedAt: 'desc' },
  },
  jobTitles: {
    where: { endedAt: null },
    select: {
      id: true,
      jobTitleId: true,
      startedAt: true,
      isPrimary: true,
      jobTitle: {
        select: {
          name: true,
          isActive: true,
        },
      },
    },
    orderBy: { startedAt: 'desc' },
  },
} satisfies Prisma.UserSelect;

export type StaffRecord = Prisma.UserGetPayload<{ select: typeof STAFF_SELECT }>;

export type StaffView = {
  id: number;
  name: string;
  email: string;
  phone: string;
  isActive: boolean;
  isEmailVerified: boolean;
  role: string;
  branch: {
    id: number;
    name: string;
    isActive: boolean;
    isOnDuty: boolean;
    startedAt: Date;
  } | null;
  jobTitle: {
    id: number;
    name: string;
    isPrimary: boolean;
    startedAt: Date;
  } | null;
};

export function toStaffView(record: StaffRecord): StaffView {
  const branch = record.branches[0] ?? null;
  const jobTitle = record.jobTitles[0] ?? null;

  return {
    id: record.id,
    name: record.name,
    email: record.email,
    phone: record.phone,
    isActive: record.isActive,
    isEmailVerified: record.isEmailVerified,
    role: record.role.name,
    branch: branch
      ? {
          id: branch.branchId,
          name: branch.branch.name,
          isActive: branch.branch.isActive,
          isOnDuty: branch.isOnDuty,
          startedAt: branch.startedAt,
        }
      : null,
    jobTitle: jobTitle
      ? {
          id: jobTitle.jobTitleId,
          name: jobTitle.jobTitle.name,
          isPrimary: jobTitle.isPrimary,
          startedAt: jobTitle.startedAt,
        }
      : null,
  };
}
