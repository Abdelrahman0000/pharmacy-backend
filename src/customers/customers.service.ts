import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RegisterCustomerDto } from './dto/register-customer.dto.js';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { EmailService } from '../email/email.service.js';

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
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
}
