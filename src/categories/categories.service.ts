import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateCategoryDto } from './dto/create-category.dto.js';
import { UpdateCategoryDto } from './dto/update-category.dto.js';

const PUBLIC_SELECT = {
  id: true,
  key: true,
  nameAr: true,
  nameEn: true,
  description: true,
  imageUrl: true,
  sortOrder: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    const categories = await this.prisma.category.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }],
      select: {
        ...PUBLIC_SELECT,
        _count: {
          select: { products: { where: { product: { isActive: true } } } },
        },
      },
    });

    return categories.map(({ _count, ...category }) => ({
      ...category,
      productCount: _count.products,
    }));
  }

  async findAllForStaff() {
    const categories = await this.prisma.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }],
      select: {
        ...PUBLIC_SELECT,
        _count: { select: { products: true } },
      },
    });

    return categories.map(({ _count, ...category }) => ({
      ...category,
      productCount: _count.products,
    }));
  }

  async findOne(key: string) {
    const category = await this.prisma.category.findFirst({
      where: { key, isActive: true },
      select: {
        ...PUBLIC_SELECT,
        _count: {
          select: { products: { where: { product: { isActive: true } } } },
        },
      },
    });

    if (!category) {
      throw new NotFoundException(`Category ${key} not found`);
    }

    const { _count, ...rest } = category;

    return { ...rest, productCount: _count.products };
  }

  async create(data: CreateCategoryDto) {
    try {
      return await this.prisma.category.create({
        data,
        select: PUBLIC_SELECT,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A category with this key already exists');
      }

      throw error;
    }
  }

  async update(id: number, data: UpdateCategoryDto) {
    await this.findByID(id);

    try {
      return await this.prisma.category.update({
        where: { id },
        data,
        select: PUBLIC_SELECT,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A category with this key already exists');
      }

      throw error;
    }
  }

  async remove(id: number) {
    const category = await this.findByID(id);

    if (!category.isActive) {
      throw new ConflictException(`Category with ID ${id} is already inactive`);
    }

    return this.prisma.category.update({
      where: { id },
      data: { isActive: false },
      select: PUBLIC_SELECT,
    });
  }

  async activate(id: number) {
    const category = await this.findByID(id);

    if (category.isActive) {
      throw new ConflictException(`Category with ID ${id} is already active`);
    }

    return this.prisma.category.update({
      where: { id },
      data: { isActive: true },
      select: PUBLIC_SELECT,
    });
  }

  private async findByID(id: number) {
    const category = await this.prisma.category.findUnique({
      where: { id },
      select: PUBLIC_SELECT,
    });

    if (!category) {
      throw new NotFoundException(`Category with ID ${id} not found`);
    }

    return category;
  }
}
