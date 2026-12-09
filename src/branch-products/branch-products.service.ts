import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateBranchProductDto } from './dto/create-branch-product.dto.js';
import { UpdateBranchProductDto } from './dto/update-branch-product.dto.js';

@Injectable()
export class BranchProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.branchProduct.findMany({
      where: {
        branch: {
          is: { isActive: true },
        },
        product: {
          is: { isActive: true },
        },
      },
      include: {
        branch: true,
        product: true,
      },
    });
  }

  async findAllForManagement(roleId: number, branchIds: number[]) {
    const where =
      roleId === 5
        ? {}
        : {
            branchId: {
              in: branchIds,
            },
          };

    return this.prisma.branchProduct.findMany({
      where,
      include: {
        branch: true,
        product: true,
      },
    });
  }

  async findOne(id: number) {
    const branchProduct = await this.prisma.branchProduct.findFirst({
      where: {
        id,
        branch: {
          is: { isActive: true },
        },
        product: {
          is: { isActive: true },
        },
      },
      include: {
        branch: true,
        product: true,
      },
    });

    if (!branchProduct) {
      throw new NotFoundException(`Branch Product with ID ${id} not found`);
    }

    return branchProduct;
  }

  private async findOneIncludingInactive(id: number) {
    const branchProduct = await this.prisma.branchProduct.findUnique({
      where: { id },
      include: {
        branch: true,
        product: true,
      },
    });

    if (!branchProduct) {
      throw new NotFoundException(`Branch Product with ID ${id} not found`);
    }

    return branchProduct;
  }

  private checkBranchAccess(
    branchId: number,
    roleId: number,
    branchIds: number[],
  ) {
    if (roleId === 5) {
      return;
    }

    if (!branchIds.includes(branchId)) {
      throw new ForbiddenException(
        'You do not have access to manage products in this branch',
      );
    }
  }

  async create(
    createBranchProductDto: CreateBranchProductDto,
    roleId: number,
    branchIds: number[],
  ) {
    this.checkBranchAccess(createBranchProductDto.branchId, roleId, branchIds);

    const branch = await this.prisma.branch.findFirst({
      where: {
        id: createBranchProductDto.branchId,
        isActive: true,
      },
    });

    if (!branch) {
      throw new NotFoundException(
        `Branch with ID ${createBranchProductDto.branchId} not found or not active`,
      );
    }

    const product = await this.prisma.product.findFirst({
      where: {
        id: createBranchProductDto.productId,
        isActive: true,
      },
    });

    if (!product) {
      throw new NotFoundException(
        `Product with ID ${createBranchProductDto.productId} not found or not active`,
      );
    }

    try {
      return await this.prisma.branchProduct.create({
        data: createBranchProductDto,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'This product is already linked to this branch',
        );
      }

      throw error;
    }
  }

  async update(
    id: number,
    updateBranchProductDto: UpdateBranchProductDto,
    roleId: number,
    branchIds: number[],
  ) {
    const branchProduct = await this.findOneIncludingInactive(id);

    this.checkBranchAccess(branchProduct.branchId, roleId, branchIds);

    if (Object.keys(updateBranchProductDto).length === 0) {
      throw new BadRequestException(
        'At least one field must be provided for update',
      );
    }

    return this.prisma.branchProduct.update({
      where: { id },
      data: updateBranchProductDto,
    });
  }

  async remove(id: number, roleId: number, branchIds: number[]) {
    const branchProduct = await this.findOneIncludingInactive(id);

    this.checkBranchAccess(branchProduct.branchId, roleId, branchIds);

    return this.prisma.branchProduct.delete({
      where: { id },
    });
  }
}
