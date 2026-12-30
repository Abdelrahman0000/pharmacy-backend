import { Injectable, UnauthorizedException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class ChatAuthService {
  constructor(private readonly prisma: PrismaService) {}

  async loadActiveUser(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        roleId: true,
        role: { select: { name: true, isActive: true } },
        branches: {
          where: { endedAt: null },
          select: { branchId: true },
        },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException();
    }
    if (!user.role.isActive) {
      throw new UnauthorizedException('Role is deactivated');
    }

    return {
      userId: user.id,
      roleId: user.roleId,
      role: user.role.name,
      branchIds: user.branches.map((branch) => branch.branchId),
    };
  }
}