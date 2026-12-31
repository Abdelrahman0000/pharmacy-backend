import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { ROLE_NAMES } from '../auth/role-names.js';
import { ChatService } from '../chat/chat.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateBranchManagerDto } from './dto/create-branch-manager.dto.js';
import { FindBranchManagersDto } from './dto/find-branch-managers.dto.js';
import { UpdateBranchManagerDto } from './dto/update-branch-manager.dto.js';
import {
  BRANCH_MANAGER_JOB_TITLE,
  BRANCH_MANAGER_MANAGEMENT_ROLES,
  loadStaffActor,
} from './staff-access.js';
import {
  assertPhoneAvailable,
  findActiveManagerOnBranch,
  lockAndLoadAssignableUser,
  lockStaffActor,
  requireActiveBranch,
  resolveRole,
} from './staff-records.js';
import { STAFF_SELECT, toStaffView } from './staff-view.js';
import type { StaffActor } from './staff.types.js';

const JOB_TITLE_SELECT = {
  id: true,
  name: true,
  isActive: true,
} satisfies Prisma.JobTitleSelect;

const MANAGED_MANAGER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  isActive: true,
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
      jobTitle: {
        select: {
          name: true,
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

@Injectable()
export class BranchManagersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly chat: ChatService,
  ) {}

  private assertBranchManagerManagementRole(actor: StaffActor): void {
    if (!BRANCH_MANAGER_MANAGEMENT_ROLES.includes(actor.role)) {
      throw new ForbiddenException(
        'You are not allowed to manage branch managers',
      );
    }
  }

  private assertBranchScope(actor: StaffActor, branchId: number): void {
    if (actor.role !== ROLE_NAMES.COMPANY_OWNER && !actor.branchIds.includes(branchId)) {
      throw new ForbiddenException('You can only manage branch managers in your assigned branches');
    }
  }

  private scopeFilter(actor: StaffActor): Prisma.UserWhereInput {
    if (actor.role === ROLE_NAMES.COMPANY_OWNER) return {};
    return { branches: { some: { branchId: { in: actor.branchIds }, endedAt: null } } };
  }

  private async assertCanManage(userId: number) {
    const actor = await loadStaffActor(this.prisma, userId);

    this.assertBranchManagerManagementRole(actor);

    return actor;
  }

  private async resolveManagerJobTitle(
    tx: Prisma.TransactionClient,
    jobTitleId?: number,
  ) {
    const jobTitle =
      jobTitleId === undefined
        ? await tx.jobTitle.findUnique({
            where: { name: BRANCH_MANAGER_JOB_TITLE },
            select: JOB_TITLE_SELECT,
          })
        : await tx.jobTitle.findUnique({
            where: { id: jobTitleId },
            select: JOB_TITLE_SELECT,
          });

    if (!jobTitle) {
      throw jobTitleId === undefined
        ? new BadRequestException(
            `The ${BRANCH_MANAGER_JOB_TITLE} job title is not configured`,
          )
        : new NotFoundException(`Job title with id ${jobTitleId} not found`);
    }

    if (!jobTitle.isActive) {
      throw new BadRequestException(
        `Job title with id ${jobTitle.id} is not active`,
      );
    }

    if (jobTitle.name !== BRANCH_MANAGER_JOB_TITLE) {
      throw new BadRequestException(
        `Job title ${jobTitle.name} cannot be assigned to a branch manager`,
      );
    }

    return jobTitle;
  }

  async appoint(userId: number, dto: CreateBranchManagerDto) {
    const actor = await this.assertCanManage(userId);

    let shouldRevokeChatAccess = false;
    let revokedUserId: number | null = null;
    let affectedConversationIds: number[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      const target = await lockAndLoadAssignableUser(tx, dto.email, actor.id);
      const { actor: lockedActor, branches } = await lockStaffActor(
        tx,
        actor.id,
        [target.id],
        [dto.branchId],
      );

      this.assertBranchManagerManagementRole(lockedActor);

      this.assertBranchScope(lockedActor, dto.branchId);
      const branch = requireActiveBranch(branches, dto.branchId);
      const jobTitle = await this.resolveManagerJobTitle(tx, dto.jobTitleId);
      const managerRole = await resolveRole(tx, ROLE_NAMES.BRANCH_MANAGER);

      if (target.role.name === ROLE_NAMES.BRANCH_MANAGER) {
        const activeBranch = target.branches[0];

        if (activeBranch?.branchId === branch.id) {
          throw new ConflictException(
            'User is already the active branch manager of this branch',
          );
        }

        if (activeBranch) {
          throw new ConflictException(
            'User is already an active branch manager of another branch; use PATCH /branch-managers/:id to transfer',
          );
        }
      }

      const existingManager = await findActiveManagerOnBranch(
        tx,
        branch.id,
        target.id,
      );

      if (existingManager) {
        throw new ConflictException(
          `Branch ${branch.name} already has an active branch manager`,
        );
      }

      const previousEmployeeBranches = target.role.name === ROLE_NAMES.EMPLOYEE
        ? target.branches.map((branch) => branch.branchId).filter((branchId) => branchId !== dto.branchId)
        : [];
      if (previousEmployeeBranches.length > 0) {
        affectedConversationIds = await this.chat.unassignForEmployee(
          tx,
          target.id,
          previousEmployeeBranches,
          'EMPLOYEE_MOVED',
        );
        shouldRevokeChatAccess = true;
        revokedUserId = target.id;
      }

      const now = new Date();

      if (target.role.id !== managerRole.id) {
        await tx.user.update({
          where: { id: target.id },
          data: { roleId: managerRole.id },
        });

        await tx.userRoleHistory.create({
          data: {
            userId: target.id,
            oldRoleId: target.role.id,
            newRoleId: managerRole.id,
            changedById: lockedActor.id,
          },
        });
      }

      await tx.userBranch.updateMany({
        where: { userId: target.id, endedAt: null },
        data: { endedAt: now },
      });

      await tx.userJobTitle.updateMany({
        where: { userId: target.id, endedAt: null },
        data: { endedAt: now },
      });

      const assignment = await tx.userBranch.create({
        data: { userId: target.id, branchId: branch.id },
      });

      await tx.userJobTitle.create({
        data: { userId: target.id, jobTitleId: jobTitle.id, isPrimary: true },
      });

      await this.notifications.notifyBranchManagerAppointed(tx, {
        managerId: target.id,
        managerName: target.name,
        branchId: branch.id,
        branchName: branch.name,
        assignmentId: assignment.id,
        actorId: lockedActor.id,
      });

      const saved = await tx.user.findUniqueOrThrow({
        where: { id: target.id },
        select: STAFF_SELECT,
      });

      return toStaffView(saved);
    });
    if (shouldRevokeChatAccess && revokedUserId !== null) {
      await this.chat.revokeStaffAccess(revokedUserId, affectedConversationIds);
    }
    return result;
  }

  async findAll(userId: number, query: FindBranchManagersDto) {
    const actor = await this.assertCanManage(userId);
    if (query.branchId !== undefined) this.assertBranchScope(actor, query.branchId);

    const where: Prisma.UserWhereInput = {
      role: { name: ROLE_NAMES.BRANCH_MANAGER },
      ...(query.includeInactive ? {} : { isActive: true }),
      ...this.scopeFilter(actor),
    };

    if (query.branchId !== undefined) {
      where.branches = {
        some: { branchId: query.branchId, endedAt: null },
      };
    }

    const managers = await this.prisma.user.findMany({
      where,
      select: STAFF_SELECT,
      orderBy: { id: 'asc' },
    });

    return managers.map(toStaffView);
  }

  async findOne(userId: number, id: number) {
    const actor = await this.assertCanManage(userId);

    const manager = await this.prisma.user.findFirst({
      where: { id, role: { name: ROLE_NAMES.BRANCH_MANAGER }, ...this.scopeFilter(actor) },
      select: STAFF_SELECT,
    });

    if (!manager) {
      throw new NotFoundException(`Branch manager with id ${id} not found`);
    }

    return toStaffView(manager);
  }

  async update(userId: number, id: number, dto: UpdateBranchManagerDto) {
    const actor = await this.assertCanManage(userId);

    if (dto.email !== undefined) {
      throw new BadRequestException(
        'The account email cannot be changed here. The email is the account identity and carries its verification state, and this project has no verified email-change flow; the address is left unchanged.',
      );
    }

    let shouldRevokeChatAccess = false;
    let affectedConversationIds: number[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      const { actor: lockedActor, branches } = await lockStaffActor(
        tx,
        actor.id,
        [id],
        dto.branchId === undefined ? [] : [dto.branchId],
      );

      this.assertBranchManagerManagementRole(lockedActor);

      const target = await tx.user.findUnique({
        where: { id },
        select: MANAGED_MANAGER_SELECT,
      });

      if (!target || target.role.name !== ROLE_NAMES.BRANCH_MANAGER) {
        throw new NotFoundException(`Branch manager with id ${id} not found`);
      }

      if (!target.isActive) {
        throw new ConflictException('Branch manager is deactivated');
      }

      const profileChanges: Prisma.UserUpdateInput = {};

      if (dto.name !== undefined && dto.name !== target.name) {
        profileChanges.name = dto.name;
      }

      if (dto.phone !== undefined && dto.phone !== target.phone) {
        await assertPhoneAvailable(tx, dto.phone, id);
        profileChanges.phone = dto.phone;
      }

      if (Object.keys(profileChanges).length > 0) {
        await tx.user.update({ where: { id }, data: profileChanges });
      }

      const activeBranch = target.branches[0] ?? null;
      if (activeBranch) this.assertBranchScope(lockedActor, activeBranch.branchId);
      if (dto.branchId !== undefined) this.assertBranchScope(lockedActor, dto.branchId);
      let appointment:
        | { branchId: number; branchName: string; assignmentId: number }
        | null = null;
      let transfer:
        | {
            fromBranchId: number;
            fromBranchName: string;
            toBranchId: number;
            toBranchName: string;
            assignmentId: number;
          }
        | null = null;

      if (dto.branchId !== undefined && dto.branchId !== activeBranch?.branchId) {
        const branch = requireActiveBranch(branches, dto.branchId);
        if (activeBranch) {
          affectedConversationIds = await this.chat.unassignForEmployee(
            tx,
            id,
            [activeBranch.branchId],
            'EMPLOYEE_MOVED',
          );
          shouldRevokeChatAccess = true;
        }
        const existingManager = await findActiveManagerOnBranch(
          tx,
          branch.id,
          id,
        );

        if (existingManager) {
          throw new ConflictException(
            `Branch ${branch.name} already has an active branch manager`,
          );
        }

        const now = new Date();

        await tx.userBranch.updateMany({
          where: { userId: id, endedAt: null },
          data: { endedAt: now },
        });

        const assignment = await tx.userBranch.create({
          data: { userId: id, branchId: branch.id },
        });

        if (activeBranch) {
          transfer = {
            fromBranchId: activeBranch.branchId,
            fromBranchName: activeBranch.branch.name,
            toBranchId: branch.id,
            toBranchName: branch.name,
            assignmentId: assignment.id,
          };
        } else {
          appointment = {
            branchId: branch.id,
            branchName: branch.name,
            assignmentId: assignment.id,
          };
        }
      }

      if (dto.jobTitleId !== undefined) {
        const jobTitle = await this.resolveManagerJobTitle(tx, dto.jobTitleId);
        const currentJobTitleId = target.jobTitles[0]?.jobTitleId;

        if (currentJobTitleId !== jobTitle.id) {
          await tx.userJobTitle.updateMany({
            where: { userId: id, endedAt: null },
            data: { endedAt: new Date() },
          });

          await tx.userJobTitle.create({
            data: { userId: id, jobTitleId: jobTitle.id, isPrimary: true },
          });
        }
      }

      if (appointment) {
        await this.notifications.notifyBranchManagerAppointed(tx, {
          managerId: id,
          managerName: target.name,
          branchId: appointment.branchId,
          branchName: appointment.branchName,
          assignmentId: appointment.assignmentId,
          actorId: lockedActor.id,
        });
      }

      if (transfer) {
        await this.notifications.notifyBranchManagerTransferred(tx, {
          managerId: id,
          managerName: target.name,
          fromBranchId: transfer.fromBranchId,
          fromBranchName: transfer.fromBranchName,
          toBranchId: transfer.toBranchId,
          toBranchName: transfer.toBranchName,
          assignmentId: transfer.assignmentId,
          actorId: lockedActor.id,
        });
      }

      const saved = await tx.user.findUniqueOrThrow({
        where: { id },
        select: STAFF_SELECT,
      });

      return toStaffView(saved);
    });
    if (shouldRevokeChatAccess) {
      await this.chat.revokeStaffAccess(id, affectedConversationIds);
    }
    return result;
  }

  async deactivate(userId: number, id: number) {
    const actor = await this.assertCanManage(userId);

    if (actor.id === id) {
      throw new ForbiddenException('You cannot deactivate your own account');
    }

    let affectedConversationIds: number[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      const { actor: lockedActor } = await lockStaffActor(tx, actor.id, [id]);

      this.assertBranchManagerManagementRole(lockedActor);

      const target = await tx.user.findUnique({
        where: { id },
        select: MANAGED_MANAGER_SELECT,
      });

      if (!target || target.role.name !== ROLE_NAMES.BRANCH_MANAGER) {
        throw new NotFoundException(`Branch manager with id ${id} not found`);
      }

      if (!target.isActive) {
        throw new ConflictException('Branch manager is already deactivated');
      }

      const activeBranch = target.branches[0] ?? null;
      if (activeBranch) this.assertBranchScope(lockedActor, activeBranch.branchId);
      const now = new Date();
      affectedConversationIds = await this.chat.unassignForEmployee(
        tx,
        id,
        target.branches.map((branch) => branch.branchId),
        'EMPLOYEE_DEACTIVATED',
      );

      await tx.user.update({ where: { id }, data: { isActive: false } });

      await tx.userBranch.updateMany({
        where: { userId: id, endedAt: null },
        data: { endedAt: now },
      });

      await tx.userJobTitle.updateMany({
        where: { userId: id, endedAt: null },
        data: { endedAt: now },
      });

      await this.notifications.notifyBranchManagerDeactivated(tx, {
        managerId: id,
        managerName: target.name,
        branchIds: target.branches.map((branch) => branch.branchId),
        branchName: activeBranch ? activeBranch.branch.name : null,
        assignmentId: activeBranch ? activeBranch.id : 0,
        actorId: lockedActor.id,
      });

      const saved = await tx.user.findUniqueOrThrow({
        where: { id },
        select: STAFF_SELECT,
      });

      return toStaffView(saved);
    });
    await this.chat.revokeStaffAccess(id, affectedConversationIds, true);
    return result;
  }
}
