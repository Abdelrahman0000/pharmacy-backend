import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class AccessControlService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertOwner(userId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        role: { select: { name: true, isActive: true } },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (actor.role.name !== 'COMPANY_OWNER') {
      throw new ForbiddenException('Only the company owner can manage access control');
    }
  }

  async getRoles(userId: number) {
    await this.assertOwner(userId);
    return this.prisma.role.findMany({
      orderBy: { id: 'asc' },
      include: {
        permissions: {
          include: { permission: true },
          orderBy: { permissionId: 'asc' },
        },
      },
    });
  }

  async getPermissions(userId: number) {
    await this.assertOwner(userId);
    return this.prisma.permission.findMany({
      orderBy: { code: 'asc' },
    });
  }

  async updateRolePermissions(userId: number, roleId: number, permissionIds?: number[]) {
    await this.assertOwner(userId);

    if (!Array.isArray(permissionIds) || permissionIds.some((id) => !Number.isInteger(id) || id <= 0)) {
      throw new BadRequestException('permissionIds must be an array of positive integers');
    }

    if (new Set(permissionIds).size !== permissionIds.length) {
      throw new BadRequestException('Duplicate permission IDs are not allowed');
    }

    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { id: true, name: true, isActive: true },
    });

    if (!role || !role.isActive) {
      throw new NotFoundException('Active role not found');
    }

    if (role.name === 'COMPANY_OWNER') {
      throw new ConflictException('The company owner role permissions cannot be changed');
    }

    const permissions = await this.prisma.permission.findMany({
      where: { id: { in: permissionIds }, isActive: true },
      select: { id: true },
    });

    if (permissions.length !== permissionIds.length) {
      throw new BadRequestException('One or more permissions are invalid or inactive');
    }

    await this.prisma.$transaction(async (tx) => {
      const previous = await tx.rolePermission.findMany({
        where: { roleId },
        select: { permissionId: true },
        orderBy: { permissionId: 'asc' },
      });
      await tx.rolePermission.deleteMany({ where: { roleId } });
      if (permissionIds.length > 0) {
        await tx.rolePermission.createMany({
          data: permissionIds.map((permissionId) => ({ roleId, permissionId })),
        });
      }
      await tx.accessAuditLog.create({
        data: {
          actorId: userId,
          action: 'ROLE_PERMISSIONS_UPDATED',
          targetType: 'Role',
          targetId: String(roleId),
          before: { permissionIds: previous.map(({ permissionId }) => permissionId) },
          after: { permissionIds: [...permissionIds].sort((a, b) => a - b) },
        },
      });
    });

    return this.prisma.role.findUnique({
      where: { id: roleId },
      include: {
        permissions: { include: { permission: true }, orderBy: { permissionId: 'asc' } },
      },
    });
  }

  async getActiveJobTitlesForStaff(userId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        role: {
          select: {
            name: true,
            isActive: true,
            permissions: { select: { permission: { select: { code: true } } } },
          },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    const canManageStaff = actor.role.name === 'COMPANY_OWNER' || actor.role.permissions.some(
      (item) => item.permission.code === 'MANAGE_EMPLOYEES' || item.permission.code === 'MANAGE_BRANCH_MANAGERS',
    );
    if (!canManageStaff) {
      throw new ForbiddenException('You are not allowed to view job titles');
    }

    return this.prisma.jobTitle.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  async getJobTitles(userId: number) {
    await this.assertOwner(userId);
    return this.prisma.jobTitle.findMany({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
  }

  async createJobTitle(userId: number, body: { name?: string; description?: string }) {
    await this.assertOwner(userId);
    if (body.name !== undefined && typeof body.name !== 'string') {
      throw new BadRequestException('Job title name must be a string');
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      throw new BadRequestException('Job title description must be a string');
    }
    const name = body.name?.trim();
    if (!name || name.length < 2 || name.length > 60) {
      throw new BadRequestException('Job title name must contain 2 to 60 characters');
    }
    try {
      return await this.prisma.jobTitle.create({
        data: { name, description: body.description?.trim() || null },
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        throw new ConflictException('Job title already exists');
      }
      throw error;
    }
  }

  async updateJobTitle(userId: number, id: number, body: { name?: string; description?: string; isActive?: boolean }) {
    await this.assertOwner(userId);
    if (body.name === undefined && body.description === undefined && body.isActive === undefined) {
      throw new BadRequestException('At least one field is required');
    }
    if (body.name !== undefined && typeof body.name !== 'string') {
      throw new BadRequestException('Job title name must be a string');
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      throw new BadRequestException('Job title description must be a string');
    }
    if (body.isActive !== undefined && typeof body.isActive !== 'boolean') {
      throw new BadRequestException('isActive must be a boolean');
    }
    if (body.name !== undefined && (body.name.trim().length < 2 || body.name.trim().length > 60)) {
      throw new BadRequestException('Job title name must contain 2 to 60 characters');
    }
    const existing = await this.prisma.jobTitle.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Job title not found');
    }
    if (body.isActive === false && existing.isActive) {
      const activeAssignments = await this.prisma.userJobTitle.count({ where: { jobTitleId: id, endedAt: null } });
      if (activeAssignments > 0) {
        throw new ConflictException('This job title is assigned to active staff and cannot be deactivated');
      }
    }
    try {
      return await this.prisma.jobTitle.update({
        where: { id },
        data: {
          ...(body.name !== undefined && { name: body.name.trim() }),
          ...(body.description !== undefined && { description: body.description.trim() || null }),
          ...(body.isActive !== undefined && { isActive: body.isActive }),
        },
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        throw new ConflictException('Job title already exists');
      }
      throw error;
    }
  }

  async deactivateJobTitle(userId: number, id: number) {
    await this.assertOwner(userId);
    return this.prisma.$transaction(async (tx) => {
      const title = await tx.jobTitle.findUnique({ where: { id } });
      if (!title) {
        throw new NotFoundException('Job title not found');
      }
      if (!title.isActive) {
        return title;
      }
      const activeAssignments = await tx.userJobTitle.count({
        where: { jobTitleId: id, endedAt: null },
      });
      if (activeAssignments > 0) {
        throw new ConflictException('This job title is assigned to active staff and cannot be deactivated');
      }
      return tx.jobTitle.update({ where: { id }, data: { isActive: false } });
    });
  }

  async getRoleHistory(userId: number, targetUserId?: number) {
    await this.assertOwner(userId);
    if (targetUserId !== undefined && (!Number.isInteger(targetUserId) || targetUserId <= 0)) {
      throw new BadRequestException('userId must be a positive integer');
    }
    return this.prisma.userRoleHistory.findMany({
      where: targetUserId === undefined ? {} : { userId: targetUserId },
      include: {
        user: { select: { id: true, name: true, email: true } },
        oldRole: { select: { id: true, name: true } },
        newRole: { select: { id: true, name: true } },
        changedBy: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  }
}
