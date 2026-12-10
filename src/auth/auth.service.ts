import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegisterDto } from './dto/register.dto.js';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { EmailService } from '../email/email.service.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ForgotPasswordEmailDto } from './dto/forgot-password-email.dto.js';
import { PasswordService } from '../password/Password.service.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { JwtService } from '@nestjs/jwt';
@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly passwordService: PasswordService,
  ) {}

  private readonly logger = new Logger(AuthService.name);

  async register(data: RegisterDto) {
    const existingUserByEmail = await this.prisma.user.findUnique({
      where: { email: data.email },
    });

    if (existingUserByEmail) {
      if (existingUserByEmail.isEmailVerified) {
        throw new ConflictException('User with this email already exists');
      }

      const verificationToken = await this.createVerificationToken(
        existingUserByEmail.id,
      );

      const verificationEmailSent = await this.sendVerificationEmail(
        existingUserByEmail.email,
        verificationToken,
      );

      return {
        id: existingUserByEmail.id,
        name: existingUserByEmail.name,
        email: existingUserByEmail.email,
        phone: existingUserByEmail.phone,
        address: existingUserByEmail.address,
        verificationEmailSent,
      };
    }
    const existingUserByPhone = await this.prisma.user.findUnique({
      where: { phone: data.phone },
    });
    if (existingUserByPhone) {
      throw new ConflictException('User with this phone number already exists');
    }
    const hashedPassword = await argon2.hash(data.password);

    const result = await this.prisma.$transaction(async (tx) => {
      const createNewUser = await tx.user.create({
        data: {
          ...data,
          password: hashedPassword,
          role: { connect: { name: 'CUSTOMER' } },
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          address: true,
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
    const verificationEmailSent = await this.sendVerificationEmail(
      result.user.email,
      result.verificationToken,
    );

    return { ...result.user, verificationEmailSent };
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
    return this.prisma.$transaction(async (tx) => {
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
  async resendVerification(data: ResendVerificationDto) {
    const message =
      'If the account exists and is not verified, a verification email will be sent';

    const user = await this.prisma.user.findUnique({
      where: { email: data.email },
    });

    if (!user || user.isEmailVerified) {
      return { message };
    }

    const verificationToken = await this.createVerificationToken(user.id);

    await this.sendVerificationEmail(user.email, verificationToken);

    return { message };
  }
  async login(data: LoginDto) {
    if (!data.email || !data.password) {
      throw new BadRequestException('Email and password are required');
    }

    const user = await this.prisma.user.findUnique({
      where: { email: data.email },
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
    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      tokenVersion: user.tokenVersion,
    });

    return {
      user: userWithoutPassword,
      accessToken,
    };
  }
  async forgotPassword(data: ForgotPasswordEmailDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: data.email },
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
        data: { password: hashedPassword, tokenVersion: { increment: 1 } },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          address: true,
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

  private async sendVerificationEmail(email: string, token: string) {
    try {
      await this.emailService.sendVerificationEmail(email, token);

      return true;
    } catch (error) {
      this.logger.error(
        `Failed to send verification email to ${email}`,
        error instanceof Error ? error.stack : undefined,
      );

      return false;
    }
  }

  private async createVerificationToken(userId: number) {
    const token = randomBytes(32).toString('hex');
    const hashedToken = createHash('sha256').update(token).digest('hex');

    await this.prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.deleteMany({ where: { userId } });
      await tx.emailVerificationToken.create({
        data: {
          userId,
          token: hashedToken,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
    });

    return token;
  }
}
