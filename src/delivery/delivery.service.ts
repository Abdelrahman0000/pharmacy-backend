import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { CreateDeliveryZoneDto } from './dto/delivery-zone.dto/create-delivery-zone.dto.js';
import { UpdateDeliveryZoneDto } from './dto/delivery-zone.dto/update-delivery-zone.dto.js';
import { FindDeliveryZonesDto } from './dto/delivery-zone.dto/find-delivery-zones.dto.js';
import { CreateUserAddressDto } from './dto/user-address.dto/create-user-address.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import { UpdateUserAddressDto } from './dto/user-address.dto/update-user-address.dto.js';
import { CreateBranchZoneRateDto } from './dto/branches-zone.dto/create-branch-zone-rate.dto.js';
import { FindBranchZoneRatesDto } from './dto/branches-zone.dto/find-branch-zone-rates.dto.js';
import { UpdateBranchZoneRateDto } from './dto/branches-zone.dto/update-branch-zone-rate.dto.js';
import { FindBranchRecommendationsDto } from './dto/branch-recommendation.dto/find-branch-recommendations.dto.js';

@Injectable()
export class DeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
  ) {}
  // start Deliver Area CRUD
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
  // Start USER ADRESS CRUD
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
  async updateAddress(
    userId: number,
    addressId: number,
    dto: UpdateUserAddressDto,
  ) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const address = await tx.userAddress.findFirst({
              where: {
                id: addressId,
                userId,
              },
            });

            if (!address) {
              throw new NotFoundException('Address not found');
            }

            if (dto.zoneId !== undefined) {
              const zone = await tx.deliveryZone.findUnique({
                where: { id: dto.zoneId },
                select: { id: true, isActive: true },
              });

              if (!zone) {
                throw new NotFoundException('Delivery zone not found');
              }

              if (!zone.isActive) {
                throw new BadRequestException(
                  'This delivery zone is not active',
                );
              }
            }

            if (dto.isPrimary === true) {
              await tx.userAddress.updateMany({
                where: { userId, isPrimary: true },
                data: { isPrimary: false },
              });
            }

            if (dto.isPrimary === false && address.isPrimary) {
              const anotherAddress = await tx.userAddress.findFirst({
                where: {
                  userId,
                  id: { not: addressId },
                },
                orderBy: { createdAt: 'desc' },
              });

              if (!anotherAddress) {
                throw new BadRequestException(
                  'You must have at least one primary address',
                );
              }

              await tx.userAddress.update({
                where: { id: anotherAddress.id },
                data: { isPrimary: true },
              });
            }

            return tx.userAddress.update({
              where: { id: addressId },
              data: {
                ...(dto.zoneId !== undefined && { zoneId: dto.zoneId }),
                ...(dto.label !== undefined && { label: dto.label }),
                ...(dto.street !== undefined && {
                  street: dto.street.trim(),
                }),
                ...(dto.buildingNumber !== undefined && {
                  buildingNumber: dto.buildingNumber.trim(),
                }),
                ...(dto.floor !== undefined && {
                  floor: dto.floor.trim(),
                }),
                ...(dto.apartment !== undefined && {
                  apartment: dto.apartment.trim(),
                }),
                ...(dto.landmark !== undefined && {
                  landmark: dto.landmark.trim(),
                }),
                ...(dto.latitude !== undefined && {
                  latitude: dto.latitude,
                }),
                ...(dto.longitude !== undefined && {
                  longitude: dto.longitude,
                }),
                ...(dto.isPrimary !== undefined && {
                  isPrimary: dto.isPrimary,
                }),
              },
              include: { zone: true },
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
  async deleteAddress(userId: number, addressId: number) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const address = await tx.userAddress.findFirst({
              where: {
                id: addressId,
                userId,
              },
            });

            if (!address) {
              throw new NotFoundException('Address not found');
            }

            await tx.userAddress.delete({
              where: { id: addressId },
            });

            if (address.isPrimary) {
              const nextAddress = await tx.userAddress.findFirst({
                where: { userId },
                orderBy: { createdAt: 'desc' },
              });

              if (nextAddress) {
                await tx.userAddress.update({
                  where: { id: nextAddress.id },
                  data: { isPrimary: true },
                });
              }
            }

            return { message: 'Address deleted successfully' };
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
  // start BRANCH ZONE CRUD

  async createBranchZoneRate(dto: CreateBranchZoneRateDto) {
    const branch = await this.prisma.branch.findUnique({
      where: { id: dto.branchId },
      select: {
        id: true,
        isActive: true,
        deliveryEnabled: true,
      },
    });

    if (!branch) {
      throw new NotFoundException('Branch not found');
    }

    if (!branch.isActive) {
      throw new BadRequestException('Branch is not active');
    }

    if (!branch.deliveryEnabled) {
      throw new BadRequestException('Delivery is not enabled for this branch');
    }

    const zone = await this.prisma.deliveryZone.findUnique({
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
      throw new BadRequestException('Delivery zone is not active');
    }

    if (
      dto.minMinutes !== undefined &&
      dto.maxMinutes !== undefined &&
      dto.minMinutes > dto.maxMinutes
    ) {
      throw new BadRequestException(
        'minMinutes cannot be greater than maxMinutes',
      );
    }

    try {
      return await this.prisma.branchZoneRate.create({
        data: {
          branchId: dto.branchId,
          zoneId: dto.zoneId,
          service: dto.service,
          fee: dto.fee,
          minMinutes: dto.minMinutes,
          maxMinutes: dto.maxMinutes,
        },
        include: {
          branch: true,
          zone: true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A rate already exists for this branch, zone and service',
        );
      }

      throw error;
    }
  }
  async findAllBranchZoneRates(dto: FindBranchZoneRatesDto) {
    return this.prisma.branchZoneRate.findMany({
      where: {
        ...(dto.branchId !== undefined && { branchId: dto.branchId }),
        ...(dto.zoneId !== undefined && { zoneId: dto.zoneId }),
        ...(dto.service !== undefined && { service: dto.service }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
      include: {
        branch: true,
        zone: true,
      },
      orderBy: [{ branchId: 'asc' }, { zoneId: 'asc' }, { service: 'asc' }],
    });
  }
  async updateBranchZoneRate(id: number, dto: UpdateBranchZoneRateDto) {
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException(
        'At least one field is required to update a rate',
      );
    }

    const rate = await this.prisma.branchZoneRate.findUnique({
      where: { id },
    });

    if (!rate) {
      throw new NotFoundException('Branch zone rate not found');
    }

    const minMinutes = dto.minMinutes ?? rate.minMinutes;
    const maxMinutes = dto.maxMinutes ?? rate.maxMinutes;

    if (minMinutes !== null && maxMinutes !== null && minMinutes > maxMinutes) {
      throw new BadRequestException(
        'minMinutes cannot be greater than maxMinutes',
      );
    }

    return this.prisma.branchZoneRate.update({
      where: { id },
      data: {
        ...(dto.fee !== undefined && { fee: dto.fee }),
        ...(dto.minMinutes !== undefined && {
          minMinutes: dto.minMinutes,
        }),
        ...(dto.maxMinutes !== undefined && {
          maxMinutes: dto.maxMinutes,
        }),
        ...(dto.isActive !== undefined && {
          isActive: dto.isActive,
        }),
      },
      include: {
        branch: true,
        zone: true,
      },
    });
  }
  // start branch recommendation CRUD

  async findBranchRecommendations(
    userId: number,
    dto: FindBranchRecommendationsDto,
  ) {
    // 1. التأكد أن العنوان يخص المستخدم الحالي
    const address = await this.prisma.userAddress.findFirst({
      where: {
        id: dto.addressId,
        userId,
      },
      select: {
        id: true,
        zoneId: true,
        zone: {
          select: {
            id: true,
            isActive: true,
          },
        },
      },
    });

    if (!address) {
      throw new NotFoundException('Address not found');
    }

    if (!address.zone.isActive) {
      throw new BadRequestException('Delivery zone is not active');
    }

    // 2. تجميع المنتجات المكررة
    const requestedItems = new Map<number, number>();

    for (const item of dto.items) {
      requestedItems.set(
        item.productId,
        (requestedItems.get(item.productId) ?? 0) + item.quantity,
      );
    }

    const productIds = [...requestedItems.keys()];

    // 3. جلب الفروع التي تخدم منطقة العميل
    const branches = await this.prisma.branch.findMany({
      where: {
        isActive: true,
        deliveryEnabled: true,
        zoneRates: {
          some: {
            zoneId: address.zoneId,
            isActive: true,
            service: {
              in: ['STANDARD', 'EXPRESS'],
            },
          },
        },
      },
      select: {
        id: true,
        name: true,

        zoneRates: {
          where: {
            zoneId: address.zoneId,
            isActive: true,
            service: {
              in: ['STANDARD', 'EXPRESS'],
            },
          },
          select: {
            service: true,
            fee: true,
            minMinutes: true,
            maxMinutes: true,
          },
        },

        products: {
          where: {
            productId: {
              in: productIds,
            },
            isAvailable: true,
          },
          select: {
            productId: true,
            sellingPrice: true,
          },
        },

        inventory: {
          where: {
            batch: {
              productId: {
                in: productIds,
              },
              expiryDate: {
                gt: new Date(),
              },
            },
          },
          select: {
            quantity: true,
            reservedQuantity: true,
            batch: {
              select: {
                productId: true,
              },
            },
          },
        },
      },
    });

    // 4. تقييم كل فرع
    const evaluatedBranches = await Promise.all(
      branches.map(async (branch) => {
        const availableQuantities = new Map<number, number>();

        for (const stock of branch.inventory) {
          const productId = stock.batch.productId;

          const available = stock.quantity - stock.reservedQuantity;

          availableQuantities.set(
            productId,
            (availableQuantities.get(productId) ?? 0) + Math.max(available, 0),
          );
        }

        const prices = new Map(
          branch.products.map((product) => [
            product.productId,
            product.sellingPrice,
          ]),
        );

        const missingItems = [];
        const availableItems = [];

        // التحقق من توافر كل المنتجات والكميات
        for (const [productId, requiredQuantity] of requestedItems) {
          const availableQuantity = availableQuantities.get(productId) ?? 0;

          const sellingPrice = prices.get(productId);

          if (
            availableQuantity < requiredQuantity ||
            sellingPrice === undefined
          ) {
            missingItems.push({
              productId,
              requestedQuantity: requiredQuantity,
              availableQuantity,
            });
          } else {
            availableItems.push({
              productId,
              quantity: requiredQuantity,
              unitPrice: sellingPrice,
              totalPrice: Number(sellingPrice) * requiredQuantity,
            });
          }
        }

        const canFulfillOrder = missingItems.length === 0;

        const standardRate = branch.zoneRates.find(
          (rate) => rate.service === 'STANDARD',
        );

        const expressRate = branch.zoneRates.find(
          (rate) => rate.service === 'EXPRESS',
        );

        const services = [];

        // STANDARD: متاحة عند وجود سعر نشط
        if (standardRate) {
          services.push({
            type: 'STANDARD',
            fee: standardRate.fee,
            minMinutes: standardRate.minMinutes,
            maxMinutes: standardRate.maxMinutes,
          });
        }

        // EXPRESS: تحتاج توافر المنتجات والسعة الكافية للسائقين
        if (expressRate && canFulfillOrder) {
          const [availableDrivers, openExpressOrders] = await Promise.all([
            this.countAvailableDrivers(branch.id),

            this.prisma.order.count({
              where: {
                branchId: branch.id,
                service: {
                  in: ['EXPRESS', 'SUPER_EXPRESS'],
                },
                status: {
                  in: [
                    'PENDING',
                    'PREPARING',
                    'READY_FOR_DELIVERY',
                    'CANCELLATION_REQUESTED',
                  ],
                },
                OR: [
                  {
                    delivery: null,
                  },
                  {
                    delivery: {
                      is: {
                        tripId: null,
                      },
                    },
                  },
                ],
              },
            }),
          ]);

          if (availableDrivers > openExpressOrders) {
            services.push({
              type: 'EXPRESS',
              fee: expressRate.fee,
              minMinutes: expressRate.minMinutes,
              maxMinutes: expressRate.maxMinutes,
            });
          }
        }

        return {
          branchId: branch.id,
          branchName: branch.name,
          canFulfillOrder,
          availableItems,
          missingItems,
          services,
        };
      }),
    );

    // 5. اختيار وترتيب الفروع القادرة على تنفيذ الطلب
    const eligibleBranches = evaluatedBranches
      .filter((branch) => branch.canFulfillOrder)
      .sort((a, b) => {
        const aService =
          a.services.find((service) => service.type === 'STANDARD') ??
          a.services[0];

        const bService =
          b.services.find((service) => service.type === 'STANDARD') ??
          b.services[0];

        const aMax = aService?.maxMinutes ?? Number.MAX_SAFE_INTEGER;
        const bMax = bService?.maxMinutes ?? Number.MAX_SAFE_INTEGER;

        const aMin = aService?.minMinutes ?? Number.MAX_SAFE_INTEGER;
        const bMin = bService?.minMinutes ?? Number.MAX_SAFE_INTEGER;

        return (
          aMax - bMax ||
          aMin - bMin ||
          Number(aService?.fee ?? 0) - Number(bService?.fee ?? 0)
        );
      });

    // 6. إرجاع النتيجة
    return {
      addressId: address.id,
      zoneId: address.zoneId,

      hasAvailableBranch: eligibleBranches.length > 0,

      recommendedBranch: eligibleBranches[0] ?? null,

      alternatives: eligibleBranches.slice(1),

      unavailableBranches: evaluatedBranches.filter(
        (branch) => !branch.canFulfillOrder,
      ),
    };
  }
  async countAvailableDrivers(branchId: number) {
    const drivers = await this.prisma.userBranch.findMany({
      where: {
        branchId,
        endedAt: null,
        isOnDuty: true,
        user: {
          isActive: true,
          role: {
            isActive: true,
          },
          jobTitles: {
            some: {
              endedAt: null,
              jobTitle: {
                name: 'DELIVERY_AGENT',
                isActive: true,
              },
            },
          },
          drivenTrips: {
            none: {
              status: {
                in: ['PLANNED', 'IN_PROGRESS', 'RETURNING'],
              },
            },
          },
        },
      },
      select: {
        userId: true,
      },
    });

    return new Set(drivers.map((driver) => driver.userId)).size;
  }
}
