import {
  BadRequestException,
  ConflictException,
  Injectable,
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
import { JwtService } from '@nestjs/jwt';
@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly passwordService: PasswordService,
  ) {}

  async register(data: RegisterDto) {
    const existingUserByEmail = await this.prisma.user.findUnique({
      where: { email: data.email },
    });

    if (existingUserByEmail) {
      throw new ConflictException('User with this email already exists');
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
          name: data.name,
          email: data.email,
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
    const accessToken = await this.jwt.signAsync({ sub: user.id });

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
