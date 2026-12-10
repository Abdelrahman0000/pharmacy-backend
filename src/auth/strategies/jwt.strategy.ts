import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: { sub: number; tokenVersion: number }) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        isActive: true,
        roleId: true,
        tokenVersion: true,
        role: {
          select: {
            isActive: true,
          },
        },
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

    if (
      !user ||
      !user.isActive ||
      !user.role.isActive ||
      payload.tokenVersion !== user.tokenVersion
    ) {
      throw new UnauthorizedException();
    }

    return {
      userId: user.id,
      roleId: user.roleId,
      branchIds: user.branches.map((branch) => branch.branchId),
    };
  }
}
