import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findAllUsers(
    requestingUserId: number,
    roleId: number,
    branchIds: number[],
  ) {
    if (roleId !== 3 && roleId !== 4 && roleId !== 5) {
      throw new ForbiddenException('You do not have permission to view users');
    }

    const where =
      roleId === 5
        ? {}
        : {
            branches: {
              some: {
                branchId: {
                  in: branchIds,
                },
                endedAt: null,
              },
            },
          };

    return this.prisma.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        address: true,
        email: true,
        phone: true,
        isActive: true,
        isPhoneVerified: true,
        branches: {
          where: {
            endedAt: null,
          },
          select: {
            branchId: true,
          },
        },
      },
    });
  }

  async findMyProfile(id: number) {
    const user = await this.prisma.user.findUnique({
      where: {
        id: id,
      },
      select: {
        id: true,
        name: true,
        address: true,
        email: true,
        phone: true,
        isActive: true,
        isPhoneVerified: true,
      },
    });

    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    return user;
  }

  async findUserById(
    id: number,
    requestingUserId: number,
    roleId: number,
    branchIds: number[],
  ) {
    if (roleId !== 3 && roleId !== 4 && roleId !== 5) {
      throw new ForbiddenException('You do not have permission to view users');
    }

    const where =
      roleId === 5
        ? { id: id }
        : {
            id: id,
            branches: {
              some: {
                branchId: {
                  in: branchIds,
                },
                endedAt: null,
              },
            },
          };

    const user = await this.prisma.user.findFirst({
      where,
      select: {
        id: true,
        name: true,
        address: true,
        email: true,
        phone: true,
        isActive: true,
        isPhoneVerified: true,
      },
    });

    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    return user;
  }
}
