import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegisterDto } from './dto/register.dto.js';
import * as argon2 from 'argon2';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { BootstrapOwnerDto } from './dto/bootstrap-owner.dto.js';
import { EmailService } from '../email/email.service.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ForgotPasswordEmailDto } from './dto/forgot-password-email.dto.js';
import { PasswordService } from '../password/Password.service.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../generated/prisma/client.js';
@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly passwordService: PasswordService,
    private readonly configService: ConfigService,
  ) {}

  async getSession(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: {
          select: {
            name: true,
            permissions: {
              where: {
                permission: { isActive: true },
              },
              select: {
                permission: {
                  select: { code: true },
                },
              },
            },
          },
        },
        branches: {
          where: { endedAt: null },
          select: {
            branchId: true,
            isOnDuty: true,
            branch: {
              select: {
                id: true,
                name: true,
              },
            },
          },
          orderBy: { branchId: 'asc' },
        },
        jobTitles: {
          where: {
            endedAt: null,
            isPrimary: true,
            jobTitle: { isActive: true },
          },
          select: {
            jobTitle: {
              select: {
                id: true,
                name: true,
              },
            },
          },
          orderBy: { startedAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException();
    }

    const isOwner = user.role.name === 'COMPANY_OWNER';

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
      role: { name: user.role.name },
      permissions: user.role.permissions.map(({ permission }) => permission.code),
      branchScope: isOwner ? 'ALL' : 'ASSIGNED',
      branches: isOwner
        ? []
        : user.branches.map(({ branch, isOnDuty }) => ({
            id: branch.id,
            name: branch.name,
            isOnDuty,
          })),
      jobTitle: user.jobTitles[0]?.jobTitle ?? null,
    };
  }


  async bootstrapOwner(data: BootstrapOwnerDto) {
    const configuredSecret = this.configService.get<string>('BOOTSTRAP_OWNER_SECRET');
    if (!configuredSecret || configuredSecret.length < 32) {
      throw new UnauthorizedException('Owner bootstrap is not configured');
    }

    const suppliedSecret = Buffer.from(data.secret);
    const expectedSecret = Buffer.from(configuredSecret);
    if (
      suppliedSecret.length !== expectedSecret.length ||
      !timingSafeEqual(suppliedSecret, expectedSecret)
    ) {
      throw new UnauthorizedException('Invalid bootstrap credentials');
    }

    const email = data.email.trim().toLowerCase();
    const hashedPassword = await argon2.hash(data.password);

    const owner = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(918273645)`;

      const existingOwner = await tx.user.findFirst({
        where: { role: { name: 'COMPANY_OWNER' } },
        select: { id: true },
      });
      if (existingOwner) {
        throw new ConflictException('The company owner has already been initialized');
      }

      const role = await tx.role.findUnique({
        where: { name: 'COMPANY_OWNER' },
        select: { id: true },
      });
      if (!role) {
        throw new ConflictException('Role seed must run before owner bootstrap');
      }

      return tx.user.create({
        data: {
          name: data.name.trim(),
          email,
          phone: data.phone.trim(),
          password: hashedPassword,
          isActive: true,
          isEmailVerified: true,
          roleId: role.id,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          sessionVersion: true,
        },
      });
    });

    const accessToken = await this.jwt.signAsync({
      sub: owner.id,
      sessionVersion: owner.sessionVersion,
    });
    const { sessionVersion, ...user } = owner;
    return { user, accessToken };
  }

  async register(data: RegisterDto) {
    const email = data.email.trim().toLowerCase();
    const existingUserByEmail = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUserByEmail) {
      throw new ConflictException('هذا البريد الإلكتروني مسجل بالفعل');
    }
    const existingUserByPhone = await this.prisma.user.findUnique({
      where: { phone: data.phone },
    });
    if (existingUserByPhone) {
      throw new ConflictException('رقم الهاتف مسجل بالفعل');
    }
    const hashedPassword = await argon2.hash(data.password);

    let result: {
      user: { id: number; name: string; email: string; phone: string };
      verificationToken: string;
    };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const createNewUser = await tx.user.create({
          data: {
            name: data.name,
            email,
            phone: data.phone,
            password: hashedPassword,
            role: { connect: { name: 'CUSTOMER' } },
          },
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        });

        const token = randomBytes(32).toString('hex');
        const hashedToken = createHash('sha256').update(token).digest('hex');

        await tx.emailVerificationToken.create({
          data: {
            userId: createNewUser.id,
            token: hashedToken,
            expiresAt: new Date(Date.now() + 30 * 60 * 1000),
          },
        });

        return {
          user: createNewUser,
          verificationToken: token,
        };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const target = String(
          (error.meta as { target?: unknown } | undefined)?.target ?? '',
        );
        if (target.includes('phone')) {
          throw new ConflictException('رقم الهاتف مسجل بالفعل');
        }
        throw new ConflictException('هذا البريد الإلكتروني مسجل بالفعل');
      }
      throw error;
    }
    await this.emailService.sendVerificationEmail(
      result.user.email,
      result.verificationToken,
    );
    return result.user;
  }
  async verifyEmail(token: VerifyEmailDto) {
    const hashedToken = createHash('sha256').update(token.token).digest('hex');
    const existingToken = await this.prisma.emailVerificationToken.findUnique({
      where: { token: hashedToken },
    });
    if (!existingToken) {
      throw new BadRequestException('Invalid or expired token');
    }
    if (existingToken.expiresAt < new Date()) {
      throw new BadRequestException('Token has expired');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: existingToken.userId },
        data: { isEmailVerified: true },
      });
      await tx.emailVerificationToken.delete({
        where: { token: hashedToken },
      });
      return { message: 'Email verified successfully' };
    });
  }
  async login(data: LoginDto) {
    if (!data.email || !data.password) {
      throw new BadRequestException('Email and password are required');
    }

    const email = data.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new BadRequestException('Invalid email or password');
    }

    const isPasswordValid = await argon2.verify(user.password, data.password);
    if (!isPasswordValid) {
      throw new BadRequestException('Invalid email or password');
    }
    if (!user.isEmailVerified) {
      throw new BadRequestException('Email is not verified');
    }
    if (user.isActive === false) {
      throw new BadRequestException('Account is deactivated');
    }
    const { password, ...userWithoutPassword } = user;
    const accessToken = await this.jwt.signAsync({ sub: user.id });

    return {
      user: userWithoutPassword,
      accessToken,
    };
  }
  async forgotPassword(data: ForgotPasswordEmailDto) {
    const email = data.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
    });
    if (!user) {
      return { message: 'If the email exists, a reset link will be sent' };
    }

    const token = randomBytes(32).toString('hex');
    const hashedToken = createHash('sha256').update(token).digest('hex');
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.deleteMany({
        where: { userId: user.id },
      });
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          token: hashedToken,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
    });
    await this.passwordService.sendPasswordResetEmail(user.email, token);
    return { message: 'If the email exists, a reset link will be sent' };
  }

  async resetPassword(data: ResetPasswordDto) {
    const hashedToken = createHash('sha256').update(data.token).digest('hex');

    const existingToken = await this.prisma.passwordResetToken.findUnique({
      where: { token: hashedToken },
    });

    if (!existingToken || existingToken.expiresAt <= new Date()) {
      throw new BadRequestException('Invalid or expired token');
    }

    const hashedPassword = await argon2.hash(data.password);

    return this.prisma.$transaction(async (tx) => {
      const deletedToken = await tx.passwordResetToken.deleteMany({
        where: {
          token: hashedToken,
          expiresAt: { gt: new Date() },
        },
      });

      if (deletedToken.count !== 1) {
        throw new BadRequestException('Invalid or expired token');
      }

      const user = await tx.user.update({
        where: { id: existingToken.userId },
        data: { password: hashedPassword },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          isEmailVerified: true,
          isActive: true,
        },
      });

      return {
        message: 'Password reset successfully',
        user,
      };
    });
  }
}
