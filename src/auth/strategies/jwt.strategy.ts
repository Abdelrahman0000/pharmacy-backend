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

  async validate(payload: { sub: number; sessionVersion?: number }) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        isActive: true,
        sessionVersion: true,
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
    if ((payload.sessionVersion ?? 0) !== user.sessionVersion) {
      throw new UnauthorizedException('Session has been revoked');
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