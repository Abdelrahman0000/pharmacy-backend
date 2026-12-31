import 'dotenv/config';

import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../src/generated/prisma/client.js';

const DEMO_PASSWORD = 'PharmoraDemo@2027';
const STAFF_PER_BRANCH = [
  { kind: 'manager', count: 1, role: 'BRANCH_MANAGER', title: 'BRANCH_MANAGER', label: 'مدير الفرع' },
  { kind: 'employee', count: 2, role: 'EMPLOYEE', title: 'EMPLOYEE', label: 'موظف' },
  { kind: 'driver', count: 2, role: 'EMPLOYEE', title: 'DELIVERY_AGENT', label: 'مندوب توصيل' },
] as const;

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Demo staff seed is blocked when NODE_ENV=production');
  }

  if (process.env.ALLOW_DEMO_STAFF_SEED !== 'true') {
    throw new Error('Set ALLOW_DEMO_STAFF_SEED=true to explicitly enable demo staff creation');
  }

  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });

  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });

    if (branches.length === 0) {
      throw new Error('No active branches found; demo staff were not created');
    }

    const roles = await prisma.role.findMany({
      where: { name: { in: ['BRANCH_MANAGER', 'EMPLOYEE'] }, isActive: true },
      select: { id: true, name: true },
    });
    const roleIds = new Map(roles.map((role) => [role.name, role.id]));

    if (!roleIds.has('BRANCH_MANAGER') || !roleIds.has('EMPLOYEE')) {
      throw new Error('Run the standard role seed before creating demo staff');
    }

    const titleNames = [...new Set(STAFF_PER_BRANCH.map((staff) => staff.title))];
    const titles = new Map<string, number>();

    for (const name of titleNames) {
      const title = await prisma.jobTitle.upsert({
        where: { name },
        create: { name, description: name.replaceAll('_', ' ').toLowerCase(), isActive: true },
        update: { isActive: true },
        select: { id: true },
      });
      titles.set(name, title.id);
    }

    const passwordHash = await argon2.hash(DEMO_PASSWORD);
    const credentials: { branch: string; role: string; name: string; email: string; phone: string }[] = [];

    for (const branch of branches) {
      for (const group of STAFF_PER_BRANCH) {
        for (let index = 1; index <= group.count; index += 1) {
          const suffix = group.kind === 'manager' ? 'manager' : group.kind + String(index).padStart(2, '0');
          const email = `demo.${suffix}.branch${branch.id}@pharmora.test`;
          const phone = `010${String(branch.id).padStart(4, '0')}${String(group.kind === 'manager' ? 0 : group.kind === 'employee' ? 1 : 2)}${String(index).padStart(3, '0')}`;
          const name = `${group.label} ${index} - ${branch.name}`;
          const roleId = roleIds.get(group.role);
          const jobTitleId = titles.get(group.title);

          if (!roleId || !jobTitleId) {
            throw new Error(`Missing role or job title for ${email}`);
          }

          const user = await prisma.user.upsert({
            where: { email },
            create: {
              name,
              email,
              phone,
              password: passwordHash,
              roleId,
              isActive: true,
              isEmailVerified: true,
              isPhoneVerified: true,
            },
            update: {
              name,
              phone,
              password: passwordHash,
              roleId,
              isActive: true,
              isEmailVerified: true,
              isPhoneVerified: true,
            },
            select: { id: true },
          });

          const assignment = await prisma.userBranch.findFirst({
            where: { userId: user.id, branchId: branch.id, endedAt: null },
            select: { id: true },
          });

          if (assignment) {
            await prisma.userBranch.update({
              where: { id: assignment.id },
              data: { isOnDuty: true },
            });
          } else {
            await prisma.userBranch.create({
              data: { userId: user.id, branchId: branch.id, isOnDuty: true },
            });
          }

          const jobAssignment = await prisma.userJobTitle.findFirst({
            where: { userId: user.id, jobTitleId, endedAt: null },
            select: { id: true },
          });

          if (!jobAssignment) {
            await prisma.userJobTitle.create({
              data: { userId: user.id, jobTitleId, isPrimary: true },
            });
          }

          credentials.push({
            branch: branch.name,
            role: group.label,
            name,
            email,
            phone,
          });
        }
      }
    }

    console.log(`Created or refreshed ${credentials.length} demo staff accounts across ${branches.length} active branches.`);
    console.log(`Shared demo password: ${DEMO_PASSWORD}`);
    console.table(credentials);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
