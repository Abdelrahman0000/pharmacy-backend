import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateBranchProductDto } from './dto/create-branch-product.dto.js';
import { UpdateBranchProductDto } from './dto/update-branch-product.dto.js';
import { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class BranchProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.branchProduct.findMany({
      where: {
        isAvailable: true,
        branch: {
          isActive: true,
        },
        product: {
          isActive: true,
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
        isAvailable: true,
        branch: {
          isActive: true,
        },
        product: {
          isActive: true,
        },
      },
      include: {
        branch: true,
        product: true,
      },
    });

    if (!branchProduct) {
      throw new NotFoundException('Branch product not found');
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
      throw new NotFoundException('Branch product not found');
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
      throw new ForbiddenException('You do not have access to this branch');
    }
  }

  async create(
    dto: CreateBranchProductDto,
    roleId: number,
    branchIds: number[],
  ) {
    this.checkBranchAccess(dto.branchId, roleId, branchIds);

    const [branch, product] = await Promise.all([
      this.prisma.branch.findFirst({
        where: {
          id: dto.branchId,
          isActive: true,
        },
      }),
      this.prisma.product.findFirst({
        where: {
          id: dto.productId,
          isActive: true,
        },
      }),
    ]);

    if (!branch) {
      throw new NotFoundException('Active branch not found');
    }

    if (!product) {
      throw new NotFoundException('Active product not found');
    }

    try {
      return await this.prisma.branchProduct.create({
        data: {
          branchId: dto.branchId,
          productId: dto.productId,
          sellingPrice: dto.sellingPrice,
          isAvailable: dto.isAvailable ?? true,
        },
        include: {
          branch: true,
          product: true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'This product already exists in this branch',
        );
      }

      throw error;
    }
  }

  async update(
    id: number,
    dto: UpdateBranchProductDto,
    roleId: number,
    branchIds: number[],
  ) {
    const branchProduct = await this.findOneIncludingInactive(id);

    this.checkBranchAccess(branchProduct.branchId, roleId, branchIds);

    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('At least one field must be provided');
    }

    return this.prisma.branchProduct.update({
      where: { id },
      data: dto,
      include: {
        branch: true,
        product: true,
      },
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
