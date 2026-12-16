import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { CreateDeliveryZoneDto } from './dto/create-delivery-zone.dto.js';
import { UpdateDeliveryZoneDto } from './dto/update-delivery-zone.dto.js';
import { FindDeliveryZonesDto } from './dto/find-delivery-zones.dto.js';
import { CreateUserAddressDto } from './dto/create-user-address.dto.js';
import { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class DeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
  ) {}

  async createZone(dto: CreateDeliveryZoneDto) {
    try {
      return await this.prisma.deliveryZone.create({
        data: {
          governorate: dto.governorate.trim(),
          city: dto.city.trim(),
          name: dto.name.trim(),
        },
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('This delivery zone already exists');
      }

      throw error;
    }
  }

  async findActiveZones() {
    return this.prisma.deliveryZone.findMany({
      where: {
        isActive: true,
      },
      orderBy: [{ governorate: 'asc' }, { city: 'asc' }, { name: 'asc' }],
    });
  }
  async findOneZone(id: number) {
    const zone = await this.prisma.deliveryZone.findUnique({
      where: { id },
    });

    if (!zone) {
      throw new NotFoundException('Delivery zone not found');
    }

    return zone;
  }
  async updateZone(id: number, dto: UpdateDeliveryZoneDto) {
    await this.findOneZone(id);

    try {
      return await this.prisma.deliveryZone.update({
        where: { id },
        data: dto,
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('This delivery zone already exists');
      }

      throw error;
    }
  }
  async deactivateZone(id: number) {
    await this.findOneZone(id);

    return this.prisma.deliveryZone.update({
      where: { id },
      data: { isActive: false },
    });
  }
  async activateZone(id: number) {
    await this.findOneZone(id);

    return this.prisma.deliveryZone.update({
      where: { id },
      data: { isActive: true },
    });
  }
  async findAllZones(dto: FindDeliveryZonesDto) {
    return this.prisma.deliveryZone.findMany({
      where: {
        ...(dto.governorate && {
          governorate: {
            contains: dto.governorate,
            mode: 'insensitive',
          },
        }),

        ...(dto.city && {
          city: {
            contains: dto.city,
            mode: 'insensitive',
          },
        }),

        ...(dto.isActive !== undefined && {
          isActive: dto.isActive === 'true',
        }),
      },
      orderBy: [{ governorate: 'asc' }, { city: 'asc' }, { name: 'asc' }],
    });
  }
  async createAddress(userId: number, dto: CreateUserAddressDto) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const zone = await tx.deliveryZone.findUnique({
              where: { id: dto.zoneId },
              select: {
                id: true,
                isActive: true,
              },
            });

            if (!zone) {
              throw new NotFoundException('Delivery zone not found');
            }

            if (!zone.isActive) {
              throw new BadRequestException('This delivery zone is not active');
            }

            const addressesCount = await tx.userAddress.count({
              where: { userId },
            });

            const isPrimary = dto.isPrimary === true || addressesCount === 0;

            if (isPrimary) {
              await tx.userAddress.updateMany({
                where: {
                  userId,
                  isPrimary: true,
                },
                data: {
                  isPrimary: false,
                },
              });
            }

            return tx.userAddress.create({
              data: {
                userId,
                zoneId: dto.zoneId,
                label: dto.label,
                street: dto.street.trim(),
                buildingNumber: dto.buildingNumber.trim(),
                floor: dto.floor?.trim(),
                apartment: dto.apartment?.trim(),
                landmark: dto.landmark?.trim(),
                latitude: dto.latitude,
                longitude: dto.longitude,
                isPrimary,
              },
              include: {
                zone: true,
              },
            });
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034' &&
          attempt < maxAttempts
        ) {
          continue;
        }

        throw error;
      }
    }
  }
  async findMyAddresses(userId: number) {
    return this.prisma.userAddress.findMany({
      where: { userId },
      include: {
        zone: true,
      },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
    });
  }
}
