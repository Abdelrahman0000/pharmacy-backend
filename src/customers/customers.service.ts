import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegisterCustomerDto } from './dto/register-customer.dto.js';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { EmailService } from '../email/email.service.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { LoginCustomerDto } from './dto/login-customer.dto.js';
import { ForgotPasswordEmailDto } from './dto/forgot-password-email.dto.js';
import { PasswordService } from '../password/Password.service.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly passwordService: PasswordService,
  ) {}

  async registerCustomer(data: RegisterCustomerDto) {
    const findCustomerByEmail = await this.prisma.customer.findUnique({
      where: { email: data.email },
    });

    if (findCustomerByEmail) {
      throw new ConflictException('Customer with this email already exists');
    }
    const findCustomerByPhone = await this.prisma.customer.findUnique({
      where: { phone: data.phone },
    });
    if (findCustomerByPhone) {
      throw new ConflictException(
        'Customer with this phone number already exists',
      );
    }
    const hashedPassword = await argon2.hash(data.password);

    const result = await this.prisma.$transaction(async (tx) => {
      const createNewCustomer = await tx.customer.create({
        data: { ...data, password: hashedPassword },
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
          customerId: createNewCustomer.id,
          token: hashedToken,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });

      return {
        customer: createNewCustomer,
        verificationToken: token,
      };
    });
    await this.emailService.sendVerificationEmail(
      result.customer.email,
      result.verificationToken,
    );
    return result.customer;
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
      await tx.customer.update({
        where: { id: existingToken.customerId },
        data: { isEmailVerified: true },
      });
      await tx.emailVerificationToken.delete({
        where: { token: hashedToken },
      });
      return { message: 'Email verified successfully' };
    });
  }
  async loginCustomer(data: LoginCustomerDto) {
    if (!data.email || !data.password) {
      throw new BadRequestException('Email and password are required');
    }

    const customer = await this.prisma.customer.findUnique({
      where: { email: data.email },
    });

    if (!customer) {
      throw new BadRequestException('Invalid email or password');
    }

    const isPasswordValid = await argon2.verify(
      customer.password,
      data.password,
    );
    if (!isPasswordValid) {
      throw new BadRequestException('Invalid email or password');
    }
    if (!customer.isEmailVerified) {
      throw new BadRequestException('Email is not verified');
    }
    if (customer.isActive === false) {
      throw new BadRequestException('Account is deactivated');
    }
    const { password, ...customerWithoutPassword } = customer;
    return customerWithoutPassword;
  }
  async forgotPassword(data: ForgotPasswordEmailDto) {
    const customer = await this.prisma.customer.findUnique({
      where: { email: data.email },
    });
    if (!customer) {
      return { message: 'If the email exists, a reset link will be sent' };
    }

    const token = randomBytes(32).toString('hex');
    const hashedToken = createHash('sha256').update(token).digest('hex');
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.deleteMany({
        where: { customerId: customer.id },
      });
      await tx.passwordResetToken.create({
        data: {
          customerId: customer.id,
          token: hashedToken,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
    });
    await this.passwordService.sendPasswordResetEmail(customer.email, token);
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

      const customer = await tx.customer.update({
        where: { id: existingToken.customerId },
        data: { password: hashedPassword },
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
        customer,
      };
    });
  }
  async findAllUser() {
    return this.prisma.customer.findMany({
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
  async findCustomerById(id: number) {
    const customer = await this.prisma.customer.findUnique({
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
    if (!customer) {
      throw new BadRequestException(
        `there is no customer with this id : ${id}`,
      );
    }
    return customer;
  }
}
