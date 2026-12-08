import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findAllUsers() {
    return this.prisma.user.findMany({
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
  }
  async findUserById(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: id },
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
      throw new BadRequestException(`there is no user with this id : ${id}`);
    }
    return user;
  }
}
