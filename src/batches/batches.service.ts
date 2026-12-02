
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { CreateBatchDto } from './dto/create-batch.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';
import { fromZonedTime, formatInTimeZone } from 'date-fns-tz';

@Injectable()
export class BatchesService {
  constructor(private readonly prisma: PrismaService) {}

  private egyptDateToUTC(date: string) {
    return fromZonedTime(`${date}T00:00:00`, 'Africa/Cairo');
  }

  async findAll() {
    return await this.prisma.batch.findMany({
      include: { product: true },
    });
  }

  async findOne(id: number) {
    const result = await this.prisma.batch.findUnique({
      where: { id },
      include: { product: true },
    });

    if (!result) {
      throw new NotFoundException('invalid Id');
    }

    return result;
  }

  async create(createBatchDto: CreateBatchDto) {
    const product = await this.prisma.product.findFirst({
      where: {
        id: createBatchDto.productId,
        isActive: true,
      },
    });

    if (!product) {
      throw new NotFoundException(
        'the product is not found or not active',
      );
    }

    try {
      return await this.prisma.batch.create({
        data: {
          ...createBatchDto,
          expiryDate: this.egyptDateToUTC(
            createBatchDto.expiryDate,
          ),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'This product is already linked to this batch',
        );
      }

      throw error;
    }
  }

  async update(id: number, updateBatchDto: UpdateBatchDto) {
    await this.findOne(id);

    if (Object.keys(updateBatchDto).length === 0) {
      throw new BadRequestException(
        'At least one field must be provided for update',
      );
    }

    try {
      return await this.prisma.batch.update({
        where: { id },
        data: {
          ...updateBatchDto,
          ...(updateBatchDto.expiryDate !== undefined && {
            expiryDate: this.egyptDateToUTC(
              updateBatchDto.expiryDate,
            ),
          }),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'This product is already linked to this batch',
        );
      }

      throw error;
    }
  }

  async remove(id: number) {
    await this.findOne(id);

    return this.prisma.batch.delete({
      where: { id },
    });
  }

  async createTransactionBatch(
    tx: Prisma.TransactionClient,
    createBatchDto: CreateBatchDto,
  ) {
    const product = await tx.product.findFirst({
      where: {
        id: createBatchDto.productId,
        isActive: true,
      },
    });

    if (!product) {
      throw new NotFoundException(
        'The product is not found or not active',
      );
    }

    const existingBatch = await tx.batch.findUnique({
      where: {
        productId_batchNumber: {
          productId: createBatchDto.productId,
          batchNumber: createBatchDto.batchNumber,
        },
      },
    });

    if (existingBatch) {
      const existingExpiry = formatInTimeZone(
        existingBatch.expiryDate,
        'Africa/Cairo',
        'yyyy-MM-dd',
      );

      const requestedExpiry = createBatchDto.expiryDate;

      if (existingExpiry !== requestedExpiry) {
        throw new ConflictException(
          'This batch number already exists with a different expiry date',
        );
      }

      return existingBatch;
    }

    try {
      return await tx.batch.create({
        data: {
          ...createBatchDto,
          expiryDate: this.egyptDateToUTC(
            createBatchDto.expiryDate,
          ),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'This batch already exists',
        );
      }

      throw error;
    }
  }
}
