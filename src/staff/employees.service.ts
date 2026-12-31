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
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import { FindEmployeesDto } from './dto/find-employees.dto.js';
import { UpdateEmployeeDto } from './dto/update-employee.dto.js';
import {
  BRANCH_MANAGER_JOB_TITLE,
  EMPLOYEE_MANAGEMENT_ROLES,
  loadStaffActor,
} from './staff-access.js';
import {
  assertPhoneAvailable,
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

const MANAGED_EMPLOYEE_SELECT = {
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
      isOnDuty: true,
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
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly chat: ChatService,
  ) {}

  private assertEmployeeManagementRole(actor: StaffActor): void {
    if (!EMPLOYEE_MANAGEMENT_ROLES.includes(actor.role)) {
      throw new ForbiddenException('You are not allowed to manage employees');
    }
  }

  private async loadManagerActor(userId: number): Promise<StaffActor> {
    const actor = await loadStaffActor(this.prisma, userId);

    this.assertEmployeeManagementRole(actor);

    return actor;
  }

  private assertBranchScope(actor: StaffActor, branchId: number): void {
    if (actor.role === ROLE_NAMES.COMPANY_OWNER) {
      return;
    }

    if (!actor.branchIds.includes(branchId)) {
      throw new ForbiddenException(
        'You can only manage employees of your own branch',
      );
    }
  }

  private scopeFilter(actor: StaffActor): Prisma.UserWhereInput {
    if (actor.role === ROLE_NAMES.COMPANY_OWNER) {
      return {};
    }

    return {
      branches: {
        some: { branchId: { in: actor.branchIds }, endedAt: null },
      },
    };
  }

  private async resolveEmployeeJobTitle(
    tx: Prisma.TransactionClient,
    jobTitleId: number,
  ) {
    const jobTitle = await tx.jobTitle.findUnique({
      where: { id: jobTitleId },
      select: JOB_TITLE_SELECT,
    });

    if (!jobTitle) {
      throw new NotFoundException(`Job title with id ${jobTitleId} not found`);
    }

    if (!jobTitle.isActive) {
      throw new BadRequestException(
        `Job title with id ${jobTitle.id} is not active`,
      );
    }

    if (jobTitle.name === BRANCH_MANAGER_JOB_TITLE) {
      throw new BadRequestException(
        'The BRANCH_MANAGER job title cannot be assigned to an employee',
      );
    }

    return jobTitle;
  }

  async create(userId: number, dto: CreateEmployeeDto) {
    const actor = await this.loadManagerActor(userId);

    this.assertBranchScope(actor, dto.branchId);

    return this.prisma.$transaction(async (tx) => {
      const target = await lockAndLoadAssignableUser(tx, dto.email, actor.id);
      const { actor: lockedActor, branches } = await lockStaffActor(
        tx,
        actor.id,
        [target.id],
        [dto.branchId],
      );

      this.assertEmployeeManagementRole(lockedActor);

      const branch = requireActiveBranch(branches, dto.branchId);

      this.assertBranchScope(lockedActor, dto.branchId);
      const jobTitle = await this.resolveEmployeeJobTitle(tx, dto.jobTitleId);
      const employeeRole = await resolveRole(tx, ROLE_NAMES.EMPLOYEE);

      if (target.role.name === ROLE_NAMES.BRANCH_MANAGER) {
        throw new ForbiddenException(
          'A branch manager cannot be assigned as an employee',
        );
      }

      if (target.role.name === ROLE_NAMES.EMPLOYEE) {
        const activeBranch = target.branches[0];

        if (activeBranch?.branchId === branch.id) {
          throw new ConflictException(
            'User is already an employee of this branch',
          );
        }

        if (activeBranch) {
          throw new ConflictException(
            'User is already an employee of another branch; use PATCH /employees/:id to transfer',
          );
        }
      }

      const now = new Date();

      if (target.role.id !== employeeRole.id) {
        await tx.user.update({
          where: { id: target.id },
          data: { roleId: employeeRole.id },
        });

        await tx.userRoleHistory.create({
          data: {
            userId: target.id,
            oldRoleId: target.role.id,
            newRoleId: employeeRole.id,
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
        data: {
          userId: target.id,
          branchId: branch.id,
          isOnDuty: dto.isOnDuty ?? true,
        },
      });

      await tx.userJobTitle.create({
        data: { userId: target.id, jobTitleId: jobTitle.id, isPrimary: true },
      });

      await this.notifications.notifyEmployeeAppointed(tx, {
        employeeId: target.id,
        employeeName: target.name,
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
  }

  async findAll(userId: number, query: FindEmployeesDto) {
    const actor = await this.loadManagerActor(userId);

    if (query.branchId !== undefined) {
      this.assertBranchScope(actor, query.branchId);
    }

    const where: Prisma.UserWhereInput = {
      role: { name: ROLE_NAMES.EMPLOYEE },
      ...(query.includeInactive ? {} : { isActive: true }),
      ...this.scopeFilter(actor),
    };

    if (query.branchId !== undefined) {
      where.branches = {
        some: { branchId: query.branchId, endedAt: null },
      };
    }

    const employees = await this.prisma.user.findMany({
      where,
      select: STAFF_SELECT,
      orderBy: { id: 'asc' },
    });

    return employees.map(toStaffView);
  }

  async findOne(userId: number, id: number) {
    const actor = await this.loadManagerActor(userId);

    const employee = await this.prisma.user.findFirst({
      where: {
        id,
        role: { name: ROLE_NAMES.EMPLOYEE },
        ...this.scopeFilter(actor),
      },
      select: STAFF_SELECT,
    });

    if (!employee) {
      throw new NotFoundException(`Employee with id ${id} not found`);
    }

    return toStaffView(employee);
  }

  async update(userId: number, id: number, dto: UpdateEmployeeDto) {
    const actor = await this.loadManagerActor(userId);

    if (dto.email !== undefined) {
      throw new BadRequestException(
        'The account email cannot be changed here. The email is the account identity and carries its verification state, and this project has no verified email-change flow; the address is left unchanged.',
      );
    }

    if (id === actor.id) {
      throw new ForbiddenException(
        'You cannot manage your own account through employee endpoints',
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

      this.assertEmployeeManagementRole(lockedActor);

      const target = await tx.user.findUnique({
        where: { id },
        select: MANAGED_EMPLOYEE_SELECT,
      });

      if (!target || target.role.name !== ROLE_NAMES.EMPLOYEE) {
        throw new NotFoundException(`Employee with id ${id} not found`);
      }

      if (!target.isActive) {
        throw new ConflictException('Employee is deactivated');
      }

      const currentBranch = target.branches[0] ?? null;

      if (lockedActor.role !== ROLE_NAMES.COMPANY_OWNER) {
        const inScope =
          currentBranch !== null &&
          lockedActor.branchIds.includes(currentBranch.branchId);

        if (!inScope) {
          throw new NotFoundException(`Employee with id ${id} not found`);
        }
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

      if (dto.branchId !== undefined && dto.branchId !== currentBranch?.branchId) {
        this.assertBranchScope(lockedActor, dto.branchId);

        const branch = requireActiveBranch(branches, dto.branchId);
        if (currentBranch) {
          affectedConversationIds = await this.chat.unassignForEmployee(
            tx,
            id,
            [currentBranch.branchId],
            'EMPLOYEE_MOVED',
          );
          shouldRevokeChatAccess = true;
        }
        const now = new Date();

        await tx.userBranch.updateMany({
          where: { userId: id, endedAt: null },
          data: { endedAt: now },
        });

        const assignment = await tx.userBranch.create({
          data: {
            userId: id,
            branchId: branch.id,
            isOnDuty: dto.isOnDuty ?? currentBranch?.isOnDuty ?? true,
          },
        });

        if (currentBranch) {
          transfer = {
            fromBranchId: currentBranch.branchId,
            fromBranchName: currentBranch.branch.name,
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
      } else if (
        dto.isOnDuty !== undefined &&
        currentBranch !== null &&
        currentBranch.isOnDuty !== dto.isOnDuty
      ) {
        await tx.userBranch.update({
          where: { id: currentBranch.id },
          data: { isOnDuty: dto.isOnDuty },
        });
      }

      let jobTitleChange:
        | {
            previousJobTitleName: string;
            jobTitleName: string;
            userJobTitleId: number;
          }
        | null = null;

      if (dto.jobTitleId !== undefined) {
        const jobTitle = await this.resolveEmployeeJobTitle(tx, dto.jobTitleId);
        const currentJobTitle = target.jobTitles[0] ?? null;

        if (currentJobTitle?.jobTitleId !== jobTitle.id) {
          const now = new Date();

          await tx.userJobTitle.updateMany({
            where: { userId: id, endedAt: null },
            data: { endedAt: now },
          });

          const created = await tx.userJobTitle.create({
            data: { userId: id, jobTitleId: jobTitle.id, isPrimary: true },
          });

          jobTitleChange = {
            previousJobTitleName:
              currentJobTitle?.jobTitle.name ?? 'no job title',
            jobTitleName: jobTitle.name,
            userJobTitleId: created.id,
          };
        }
      }

      let notificationBranchId: number | null = null;
      let notificationBranchName: string | null = null;

      if (appointment) {
        notificationBranchId = appointment.branchId;
        notificationBranchName = appointment.branchName;
      } else if (transfer) {
        notificationBranchId = transfer.toBranchId;
        notificationBranchName = transfer.toBranchName;
      } else if (currentBranch) {
        notificationBranchId = currentBranch.branchId;
        notificationBranchName = currentBranch.branch.name;
      }

      if (appointment) {
        await this.notifications.notifyEmployeeAppointed(tx, {
          employeeId: id,
          employeeName: target.name,
          branchId: appointment.branchId,
          branchName: appointment.branchName,
          assignmentId: appointment.assignmentId,
          actorId: lockedActor.id,
        });
      }

      if (transfer) {
        await this.notifications.notifyEmployeeBranchChanged(tx, {
          employeeId: id,
          employeeName: target.name,
          fromBranchId: transfer.fromBranchId,
          fromBranchName: transfer.fromBranchName,
          toBranchId: transfer.toBranchId,
          toBranchName: transfer.toBranchName,
          assignmentId: transfer.assignmentId,
          actorId: lockedActor.id,
        });
      }

      if (jobTitleChange) {
        await this.notifications.notifyEmployeeJobTitleChanged(tx, {
          employeeId: id,
          employeeName: target.name,
          previousJobTitleName: jobTitleChange.previousJobTitleName,
          jobTitleName: jobTitleChange.jobTitleName,
          branchIds: notificationBranchId === null ? [] : [notificationBranchId],
          branchName: notificationBranchName,
          userJobTitleId: jobTitleChange.userJobTitleId,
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
    const actor = await this.loadManagerActor(userId);

    if (id === actor.id) {
      throw new ForbiddenException(
        'You cannot manage your own account through employee endpoints',
      );
    }

    let affectedConversationIds: number[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      const { actor: lockedActor } = await lockStaffActor(tx, actor.id, [id]);

      this.assertEmployeeManagementRole(lockedActor);

      const target = await tx.user.findUnique({
        where: { id },
        select: MANAGED_EMPLOYEE_SELECT,
      });

      if (!target || target.role.name !== ROLE_NAMES.EMPLOYEE) {
        throw new NotFoundException(`Employee with id ${id} not found`);
      }

      const currentBranch = target.branches[0] ?? null;

      if (lockedActor.role !== ROLE_NAMES.COMPANY_OWNER) {
        const inScope =
          currentBranch !== null &&
          lockedActor.branchIds.includes(currentBranch.branchId);

        if (!inScope) {
          throw new NotFoundException(`Employee with id ${id} not found`);
        }
      }

      if (!target.isActive) {
        throw new ConflictException('Employee is already deactivated');
      }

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

      await this.notifications.notifyEmployeeDeactivated(tx, {
        employeeId: id,
        employeeName: target.name,
        branchIds: target.branches.map((branch) => branch.branchId),
        branchName: currentBranch ? currentBranch.branch.name : null,
        assignmentId: currentBranch ? currentBranch.id : 0,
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
