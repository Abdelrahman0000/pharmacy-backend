import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      'permissions',
      [context.getHandler(), context.getClass()],
    );

    if (!requiredPermissions?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();

    const user = request.user as { userId: number; roleId: number };

    const userPermissions = await this.prisma.rolePermission.findMany({
      where: {
        roleId: user.roleId,
        // A deactivated role keeps no permissions, so it cannot reach any
        // route that declares one.
        role: {
          isActive: true,
        },
        permission: {
          isActive: true,
        },
      },
      select: {
        permission: {
          select: {
            code: true,
          },
        },
      },
    });

    const userPermissionCodes = userPermissions.map(
      (item) => item.permission.code,
    );

    const hasPermission = requiredPermissions.every((permission) =>
      userPermissionCodes.includes(permission),
    );

    if (!hasPermission) {
      throw new ForbiddenException(
        'You do not have permission to access this resource',
      );
    }

    return true;
  }
}
