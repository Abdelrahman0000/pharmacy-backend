import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  COMPANY_WIDE_ROLE,
  USER_MANAGEMENT_ROLES,
} from '../auth/role-names.js';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findAllUsers(
    requestingUserId: number,
    role: string,
    branchIds: number[],
  ) {
    if (!USER_MANAGEMENT_ROLES.includes(role)) {
      throw new ForbiddenException('You do not have permission to view users');
    }

    const where =
      role === COMPANY_WIDE_ROLE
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
            branch: { select: { name: true } },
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
    role: string,
    branchIds: number[],
  ) {
    if (!USER_MANAGEMENT_ROLES.includes(role)) {
      throw new ForbiddenException('You do not have permission to view users');
    }

    const where =
      role === COMPANY_WIDE_ROLE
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
