import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { onlineExpiryCutoff } from '../inventory/availability.js';
import { isWriteConflictError } from '../prisma/write-conflict.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { CreateDeliveryZoneDto } from './dto/delivery-zone.dto/create-delivery-zone.dto.js';
import { UpdateDeliveryZoneDto } from './dto/delivery-zone.dto/update-delivery-zone.dto.js';
import { FindDeliveryZonesDto } from './dto/delivery-zone.dto/find-delivery-zones.dto.js';
import { CreateUserAddressDto } from './dto/user-address.dto/create-user-address.dto.js';
import {
  AllocationStatus,
  ConfirmationMethod,
  DeliveryStatus,
  DeliveryTripStatus,
  OrderCancellationReason,
  OrderEventType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  SalesStatus,
  StockMovementType,
} from '../generated/prisma/client.js';
import { UpdateUserAddressDto } from './dto/user-address.dto/update-user-address.dto.js';
import { CreateBranchZoneRateDto } from './dto/branches-zone.dto/create-branch-zone-rate.dto.js';
import { FindBranchZoneRatesDto } from './dto/branches-zone.dto/find-branch-zone-rates.dto.js';
import { UpdateBranchZoneRateDto } from './dto/branches-zone.dto/update-branch-zone-rate.dto.js';
import { FindBranchRecommendationsDto } from './dto/branch-recommendation.dto/find-branch-recommendations.dto.js';
import { CreateDeliveryTripDto } from './dto/trip.dto/create-delivery-trip.dto.js';
import { EmailService } from '../email/email.service.js';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { ConfirmDeliveryDto } from './dto/trip.dto/confirm-delivery.dto.js';
import { FailDeliveryDto } from './dto/trip.dto/fail-delivery.dto.js';
import { InspectReturnDto } from './dto/trip.dto/inspect-return.dto.js';
import { NotificationsService } from '../notifications/notifications.service.js';

/** Maximum number of deliveries a single trip may carry. */
export const MAX_STOPS_PER_TRIP = 10;

/** Minimum gap between two OTP e-mails for the same delivery. */
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

export type OtpEmailItem = {
  email: string;
  otp: string;
  orderNumber: string;
  orderId: number;
};

export type OtpEmailFailure = {
  orderId: number;
  orderNumber: string;
};

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
    private readonly notificationsService: NotificationsService,
  ) {}

  /**
   * Postgres serialization failures arrive as P2034, and Prisma 7 with the pg
   * adapter also reports them as P2010 carrying a TransactionWriteConflict
   * driver adapter error (SQLSTATE 40001). Both are retryable.
   */
  private isWriteConflict(error: unknown): boolean {
    return isWriteConflictError(error);
  }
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
        if (this.isWriteConflict(error) && attempt < maxAttempts) {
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
        if (this.isWriteConflict(error) && attempt < maxAttempts) {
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
        if (this.isWriteConflict(error) && attempt < maxAttempts) {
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
    const slowestRate = await this.prisma.branchZoneRate.aggregate({
      where: {
        isActive: true,
        maxMinutes: { not: null },
        branch: { isActive: true, deliveryEnabled: true },
      },
      _max: { maxMinutes: true },
    });

    const slowestDeliveryMinutes = slowestRate._max.maxMinutes ?? 0;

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
                gt: onlineExpiryCutoff(new Date(), slowestDeliveryMinutes),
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
  private findEligibleDriverAssignments(
    tx: Prisma.TransactionClient,
    branchId: number,
  ) {
    return tx.userBranch.findMany({
      where: {
        branchId,
        endedAt: null,
        isOnDuty: true,
        user: {
          isActive: true,
          role: { isActive: true },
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
                in: [
                  DeliveryTripStatus.PLANNED,
                  DeliveryTripStatus.IN_PROGRESS,
                  DeliveryTripStatus.RETURNING,
                ],
              },
            },
          },
        },
      },
      select: {
        userId: true,
        user: {
          select: {
            id: true,
            name: true,
            phone: true,
          },
        },
      },
    });
  }

  async findEligibleDrivers(userId: number, branchId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: {
          where: {
            endedAt: null,
            branch: { isActive: true },
          },
          select: { branchId: true },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (
      !['BRANCH_MANAGER', 'MULTI_BRANCH_MANAGER', 'COMPANY_OWNER'].includes(
        actor.role.name,
      )
    ) {
      throw new ForbiddenException(
        'You are not allowed to manage delivery trips',
      );
    }

    if (
      actor.role.name !== 'COMPANY_OWNER' &&
      !actor.branches.some((branch) => branch.branchId === branchId)
    ) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }

    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, isActive: true },
      select: { id: true },
    });

    if (!branch) {
      throw new NotFoundException('Active branch not found');
    }

    const assignments = await this.prisma.$transaction((tx) =>
      this.findEligibleDriverAssignments(tx, branchId),
    );
    const drivers = new Map(
      assignments.map((assignment) => [assignment.userId, assignment.user]),
    );

    return Array.from(drivers.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  async countAvailableDrivers(branchId: number) {
    const assignments = await this.prisma.$transaction((tx) =>
      this.findEligibleDriverAssignments(tx, branchId),
    );

    return new Set(assignments.map((driver) => driver.userId)).size;
  }
  // start trip

  async findTrip(userId: number, tripId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: {
          where: { endedAt: null, branch: { isActive: true } },
          select: { branchId: true },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (!['BRANCH_MANAGER', 'MULTI_BRANCH_MANAGER', 'COMPANY_OWNER'].includes(actor.role.name)) {
      throw new ForbiddenException('You are not allowed to view delivery trips');
    }

    const trip = await this.prisma.deliveryTrip.findUnique({
      where: { id: tripId },
      include: {
        branch: { select: { id: true, name: true } },
        driver: { select: { id: true, name: true, phone: true } },
        deliveries: {
          orderBy: { stopOrder: 'asc' },
          omit: { otpHash: true },
          include: {
            order: {
              select: {
                id: true,
                orderNumber: true,
                status: true,
                recipientName: true,
                recipientPhone: true,
                addressSnapshot: true,
                totalAmount: true,
                paymentMethod: true,
              },
            },
          },
        },
      },
    });

    if (!trip) throw new NotFoundException('Delivery trip not found');
    if (actor.role.name !== 'COMPANY_OWNER' && !actor.branches.some((item) => item.branchId === trip.branchId)) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }

    return trip;
  }

  async findTrips(userId: number, branchId?: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: {
          where: { endedAt: null, branch: { isActive: true } },
          select: { branchId: true },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (!['BRANCH_MANAGER', 'MULTI_BRANCH_MANAGER', 'COMPANY_OWNER'].includes(actor.role.name)) {
      throw new ForbiddenException('You are not allowed to view delivery trips');
    }

    const branchIds = actor.branches.map((branch) => branch.branchId);
    if (branchId !== undefined && actor.role.name !== 'COMPANY_OWNER' && !branchIds.includes(branchId)) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }

    return this.prisma.deliveryTrip.findMany({
      where: {
        ...(actor.role.name !== 'COMPANY_OWNER' && {
          branchId: branchId === undefined ? { in: branchIds } : branchId,
        }),
        ...(branchId !== undefined && { branchId }),
      },
      include: {
        branch: { select: { id: true, name: true } },
        driver: { select: { id: true, name: true, phone: true } },
        deliveries: {
          orderBy: { stopOrder: 'asc' },
          omit: { otpHash: true },
          include: {
            order: {
              select: {
                id: true,
                orderNumber: true,
                status: true,
                recipientName: true,
                recipientPhone: true,
                addressSnapshot: true,
                totalAmount: true,
                paymentMethod: true,
              },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async createTrip(userId: number, dto: CreateDeliveryTripDto) {
    if (dto.orderIds.length > MAX_STOPS_PER_TRIP) {
      throw new BadRequestException(
        `A delivery trip cannot contain more than ${MAX_STOPS_PER_TRIP} stops`,
      );
    }

    // التأكد من صلاحية المستخدم
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: {
            name: true,
            isActive: true,
          },
        },
        branches: {
          where: {
            endedAt: null,
            branch: { isActive: true },
          },
          select: { branchId: true },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (
      !['BRANCH_MANAGER', 'MULTI_BRANCH_MANAGER', 'COMPANY_OWNER'].includes(
        actor.role.name,
      )
    ) {
      throw new ForbiddenException(
        'You are not allowed to manage delivery trips',
      );
    }

    if (
      actor.role.name !== 'COMPANY_OWNER' &&
      !actor.branches.some((branch) => branch.branchId === dto.branchId)
    ) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }

    // تنفيذ العملية داخل Transaction
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const branch = await tx.branch.findUnique({
              where: { id: dto.branchId },
              select: { id: true, isActive: true },
            });

            if (!branch || !branch.isActive) {
              throw new NotFoundException('Active branch not found');
            }

            // Reuse the same eligibility query as the dispatcher endpoint and capacity count.
            const eligibleDrivers = await this.findEligibleDriverAssignments(
              tx,
              dto.branchId,
            );

            if (
              !eligibleDrivers.some((driver) => driver.userId === dto.driverId)
            ) {
              throw new BadRequestException(
                'Driver is not eligible or already has an active trip',
              );
            }

            // التأكد من جاهزية كل الطلبات
            const orders = await tx.order.findMany({
              where: {
                id: { in: dto.orderIds },
                branchId: dto.branchId,
                status: OrderStatus.READY_FOR_DELIVERY,
                delivery: {
                  is: {
                    status: DeliveryStatus.WAITING_DRIVER,
                    tripId: null,
                  },
                },
              },
              select: {
                id: true,
                orderNumber: true,
              },
            });

            if (orders.length !== dto.orderIds.length) {
              throw new ConflictException(
                'Some orders are unavailable, not ready, or already assigned',
              );
            }

            const orderNumbersById = new Map(
              orders.map((order) => [order.id, order.orderNumber]),
            );

            // إنشاء الرحلة
            const trip = await tx.deliveryTrip.create({
              data: {
                branchId: dto.branchId,
                driverId: dto.driverId,
                createdById: actor.id,
                status: DeliveryTripStatus.PLANNED,
              },
            });

            // تعيين الطلبات وترتيبها داخل الرحلة
            for (const [index, orderId] of dto.orderIds.entries()) {
              const updated = await tx.delivery.updateMany({
                where: {
                  orderId,
                  tripId: null,
                  status: DeliveryStatus.WAITING_DRIVER,
                },
                data: {
                  tripId: trip.id,
                  stopOrder: index + 1,
                  status: DeliveryStatus.ASSIGNED,
                },
              });

              if (updated.count !== 1) {
                throw new ConflictException(
                  'An order was assigned to another trip',
                );
              }

              await tx.orderEvent.create({
                data: {
                  orderId,
                  actorId: actor.id,
                  type: OrderEventType.DRIVER_ASSIGNED,
                  toValue: `Trip ${trip.id}, Driver ${dto.driverId}`,
                  reason: 'Driver assigned to delivery trip',
                },
              });

              const orderNumber = orderNumbersById.get(orderId);

              if (!orderNumber) {
                throw new ConflictException(
                  'Order number is missing for an assigned order',
                );
              }

              await this.notificationsService.notifyDriverAssigned(tx, {
                orderId,
                orderNumber,
                driverId: dto.driverId,
                tripId: trip.id,
              });
            }

            return tx.deliveryTrip.findUnique({
              where: { id: trip.id },
              include: {
                driver: {
                  select: {
                    id: true,
                    name: true,
                    phone: true,
                  },
                },
                deliveries: {
                  orderBy: { stopOrder: 'asc' },
                  omit: {
                    otpHash: true,
                  },
                  include: {
                    order: {
                      select: {
                        id: true,
                        orderNumber: true,
                        recipientName: true,
                        recipientPhone: true,
                        addressSnapshot: true,
                        totalAmount: true,
                        paymentMethod: true,
                      },
                    },
                  },
                },
              },
            });
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }
  async startTrip(userId: number, tripId: number) {
    const driver = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: {
            isActive: true,
          },
        },
        jobTitles: {
          where: {
            endedAt: null,
            jobTitle: {
              name: 'DELIVERY_AGENT',
              isActive: true,
            },
          },
          select: { id: true },
        },
      },
    });

    if (
      !driver ||
      !driver.isActive ||
      !driver.role.isActive ||
      driver.jobTitles.length === 0
    ) {
      throw new ForbiddenException('You are not an active delivery agent');
    }

    const otpSecret = this.configService.get<string>('DELIVERY_OTP_SECRET');

    if (!otpSecret) {
      throw new Error('DELIVERY_OTP_SECRET is not configured');
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const result = await this.prisma.$transaction(
          async (tx) => {
            const trip = await tx.deliveryTrip.findUnique({
              where: { id: tripId },
              include: {
                deliveries: {
                  include: {
                    order: {
                      include: {
                        user: {
                          select: {
                            email: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            });

            if (!trip) {
              throw new NotFoundException('Delivery trip not found');
            }

            if (trip.driverId !== userId) {
              throw new ForbiddenException('This trip is not assigned to you');
            }

            if (trip.status !== DeliveryTripStatus.PLANNED) {
              throw new ConflictException('Only planned trips can be started');
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (
              trip.deliveries.length === 0 ||
              trip.deliveries.some(
                (delivery) =>
                  delivery.status !== DeliveryStatus.ASSIGNED ||
                  delivery.order.status !== OrderStatus.READY_FOR_DELIVERY,
              )
            ) {
              throw new ConflictException(
                'Trip contains unavailable deliveries',
              );
            }

            const now = new Date();
            const otpEmails: OtpEmailItem[] = [];

            await tx.deliveryTrip.update({
              where: { id: tripId },
              data: {
                status: DeliveryTripStatus.IN_PROGRESS,
                startedAt: now,
              },
            });

            for (const delivery of trip.deliveries) {
              const otp = randomInt(100000, 1000000).toString();
              const otpHash = createHmac('sha256', otpSecret)
                .update(`${delivery.orderId}:${otp}`)
                .digest('hex');

              await tx.delivery.update({
                where: { id: delivery.id },
                data: {
                  status: DeliveryStatus.PICKED_UP,
                  pickedUpAt: now,
                  otpHash,
                  otpSentAt: now,
                  otpExpiresAt: null,
                  otpAttempts: 0,
                  otpVerifiedAt: null,
                },
              });

              await tx.order.update({
                where: { id: delivery.orderId },
                data: {
                  status: OrderStatus.OUT_FOR_DELIVERY,
                  outForDeliveryAt: now,
                },
              });

              await tx.orderEvent.create({
                data: {
                  orderId: delivery.orderId,
                  actorId: userId,
                  type: OrderEventType.STATUS_CHANGED,
                  fromValue: OrderStatus.READY_FOR_DELIVERY,
                  toValue: OrderStatus.OUT_FOR_DELIVERY,
                  reason: `Order picked up in trip ${tripId}`,
                },
              });

              await this.notificationsService.notifyOrderOutForDelivery(tx, {
                id: delivery.orderId,
                orderNumber: delivery.order.orderNumber,
                userId: delivery.order.userId,
              });

              otpEmails.push({
                email: delivery.order.user.email,
                otp,
                orderNumber: delivery.order.orderNumber,
                orderId: delivery.orderId,
              });
            }

            const updatedTrip = await tx.deliveryTrip.findUnique({
              where: { id: tripId },
              include: {
                deliveries: {
                  orderBy: { stopOrder: 'asc' },
                  omit: { otpHash: true },
                  include: {
                    order: {
                      select: {
                        id: true,
                        orderNumber: true,
                        recipientName: true,
                        recipientPhone: true,
                        addressSnapshot: true,
                        totalAmount: true,
                        paymentMethod: true,
                      },
                    },
                  },
                },
              },
            });

            return {
              trip: updatedTrip,
              otpEmails,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );

        const otpEmailFailures = await this.sendOtpEmails(
          tripId,
          result.otpEmails,
        );

        if (otpEmailFailures.length > 0) {
          // The customer never got the code, so the resend cooldown must not
          // block the driver from asking for a new one right away.
          try {
            await this.prisma.delivery.updateMany({
              where: {
                orderId: { in: otpEmailFailures.map((item) => item.orderId) },
              },
              data: { otpSentAt: null },
            });
          } catch (error) {
            this.logger.error(
              `Failed to clear otpSentAt for trip ${tripId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }

        return {
          ...result.trip,
          otpEmailFailures,
        };
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }
  /**
   * Sends the delivery OTP e-mails outside the transaction and returns the
   * deliveries whose e-mail could not be sent. A failing e-mail must never
   * undo a committed trip, so each failure is logged and reported instead.
   */
  private async sendOtpEmails(
    tripId: number,
    items: OtpEmailItem[],
  ): Promise<OtpEmailFailure[]> {
    const results = await Promise.allSettled(
      items.map((item) =>
        this.emailService.sendDeliveryOtpEmail(
          item.email,
          item.otp,
          item.orderNumber,
        ),
      ),
    );

    const failures: OtpEmailFailure[] = [];

    results.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        const item = items[index];

        failures.push({
          orderId: item.orderId,
          orderNumber: item.orderNumber,
        });

        this.logger.error(
          `Failed to send delivery OTP email for trip ${tripId}, order ${item.orderId}: ${
            outcome.reason instanceof Error
              ? outcome.reason.message
              : String(outcome.reason)
          }`,
        );
      }
    });

    return failures;
  }

  /**
   * Re-sends the delivery OTP for a single stop of a running trip. Used when
   * the customer never received the first e-mail. The attempt counter is left
   * untouched so a resend cannot be used to bypass the five-try limit.
   *
   * The new hash is committed before the e-mail goes out, so a failed send is
   * not a no-op: the code the customer already holds stops working, the OTP
   * attempt counter is untouched, and the cooldown stamp is rolled back to its
   * previous value so the driver can retry immediately. The 503 message says
   * exactly that to the driver.
   */
  async resendDeliveryOtp(userId: number, orderId: number) {
    const driver = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: {
            isActive: true,
          },
        },
        jobTitles: {
          where: {
            endedAt: null,
            jobTitle: {
              name: 'DELIVERY_AGENT',
              isActive: true,
            },
          },
          select: { id: true },
        },
      },
    });

    if (
      !driver ||
      !driver.isActive ||
      !driver.role.isActive ||
      driver.jobTitles.length === 0
    ) {
      throw new ForbiddenException('You are not an active delivery agent');
    }

    const otpSecret = this.configService.get<string>('DELIVERY_OTP_SECRET');

    if (!otpSecret) {
      throw new Error('DELIVERY_OTP_SECRET is not configured');
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const result = await this.prisma.$transaction(
          async (tx) => {
            const delivery = await tx.delivery.findUnique({
              where: { orderId },
              include: {
                trip: true,
                order: {
                  select: {
                    id: true,
                    orderNumber: true,
                    status: true,
                    user: {
                      select: {
                        email: true,
                      },
                    },
                  },
                },
              },
            });

            if (!delivery) {
              throw new NotFoundException('Delivery not found');
            }

            if (!delivery.trip || delivery.trip.driverId !== userId) {
              throw new ForbiddenException(
                'This delivery is not assigned to you',
              );
            }

            if (delivery.trip.status !== DeliveryTripStatus.IN_PROGRESS) {
              throw new ConflictException('Trip is not in progress');
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: delivery.trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (delivery.status !== DeliveryStatus.PICKED_UP) {
              throw new ConflictException(
                'Delivery is not ready for confirmation',
              );
            }

            if (delivery.order.status !== OrderStatus.OUT_FOR_DELIVERY) {
              throw new ConflictException('Order is not out for delivery');
            }

            if (delivery.otpVerifiedAt) {
              throw new ConflictException('Delivery is already confirmed');
            }

            if (delivery.otpAttempts >= 5 || !delivery.otpHash) {
              throw new ConflictException('OTP is unavailable');
            }

            const previousOtpSentAt = delivery.otpSentAt;

            if (previousOtpSentAt) {
              const elapsedMs = Date.now() - previousOtpSentAt.getTime();
              const cooldownMs = OTP_RESEND_COOLDOWN_SECONDS * 1000;

              if (elapsedMs < cooldownMs) {
                throw new HttpException(
                  `Please wait ${Math.ceil(
                    (cooldownMs - elapsedMs) / 1000,
                  )} seconds before requesting a new OTP`,
                  HttpStatus.TOO_MANY_REQUESTS,
                );
              }
            }

            const otp = randomInt(100000, 1000000).toString();
            const otpHash = createHmac('sha256', otpSecret)
              .update(`${orderId}:${otp}`)
              .digest('hex');

            await tx.delivery.update({
              where: { id: delivery.id },
              data: {
                otpHash,
                otpSentAt: new Date(),
                otpExpiresAt: null,
              },
            });

            await tx.orderEvent.create({
              data: {
                orderId,
                actorId: userId,
                type: OrderEventType.OTP_RESENT,
                reason: `OTP re-sent by the driver in trip ${delivery.trip.id}`,
              },
            });

            return {
              tripId: delivery.trip.id,
              email: delivery.order.user.email,
              otp,
              orderNumber: delivery.order.orderNumber,
              orderId,
              previousOtpSentAt,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );

        const failures = await this.sendOtpEmails(result.tripId, [result]);

        if (failures.length > 0) {
          // Nothing was delivered, so restore the previous stamp: the driver
          // must be able to retry immediately instead of waiting a minute.
          try {
            await this.prisma.delivery.update({
              where: { orderId },
              data: { otpSentAt: result.previousOtpSentAt },
            });
          } catch (error) {
            this.logger.error(
              `Failed to restore otpSentAt for order ${orderId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }

          throw new ServiceUnavailableException(
            'Failed to send the new OTP. The previous code is no longer valid, please try again',
          );
        }

        return {
          orderId,
          orderNumber: result.orderNumber,
          resentAt: new Date(),
        };
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  async confirmDelivery(
    userId: number,
    orderId: number,
    dto: ConfirmDeliveryDto,
  ) {
    const driver = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: {
            isActive: true,
          },
        },
        jobTitles: {
          where: {
            endedAt: null,
            jobTitle: {
              name: 'DELIVERY_AGENT',
              isActive: true,
            },
          },
          select: { id: true },
        },
      },
    });

    if (
      !driver ||
      !driver.isActive ||
      !driver.role.isActive ||
      driver.jobTitles.length === 0
    ) {
      throw new ForbiddenException('You are not an active delivery agent');
    }

    const otpSecret = this.configService.get<string>('DELIVERY_OTP_SECRET');

    if (!otpSecret) {
      throw new Error('DELIVERY_OTP_SECRET is not configured');
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const result = await this.prisma.$transaction(
          async (tx) => {
            const delivery = await tx.delivery.findUnique({
              where: { orderId },
              include: {
                trip: true,
                order: {
                  include: {
                    sale: true,
                    items: {
                      include: {
                        allocations: {
                          include: {
                            inventory: {
                              include: {
                                batch: true,
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            });

            if (!delivery) {
              throw new NotFoundException('Delivery not found');
            }

            if (!delivery.trip || delivery.trip.driverId !== userId) {
              throw new ForbiddenException(
                'This delivery is not assigned to you',
              );
            }

            if (delivery.trip.status !== DeliveryTripStatus.IN_PROGRESS) {
              throw new ConflictException('Trip is not in progress');
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: delivery.trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (delivery.status !== DeliveryStatus.PICKED_UP) {
              throw new ConflictException(
                'Delivery is not ready for confirmation',
              );
            }

            if (delivery.order.status !== OrderStatus.OUT_FOR_DELIVERY) {
              throw new ConflictException('Order is not out for delivery');
            }

            if (delivery.order.sale) {
              throw new ConflictException(
                'A sale already exists for this order',
              );
            }

            if (delivery.otpVerifiedAt || !delivery.otpHash) {
              throw new ConflictException('OTP is unavailable');
            }

            if (delivery.otpAttempts >= 5) {
              throw new UnauthorizedException('OTP attempts limit exceeded');
            }

            const now = new Date();

            if (delivery.otpExpiresAt && delivery.otpExpiresAt <= now) {
              throw new UnauthorizedException('OTP has expired');
            }

            const submittedHash = createHmac('sha256', otpSecret)
              .update(`${orderId}:${dto.otp}`)
              .digest();

            const storedHash = Buffer.from(delivery.otpHash, 'hex');

            const isValidOtp =
              submittedHash.length === storedHash.length &&
              timingSafeEqual(submittedHash, storedHash);

            if (!isValidOtp) {
              const attempts = delivery.otpAttempts + 1;
              const isLocked = attempts >= 5;

              await tx.delivery.update({
                where: { id: delivery.id },
                data: {
                  otpAttempts: attempts,
                  ...(isLocked && { otpHash: null }),
                },
              });

              if (isLocked) {
                await tx.orderEvent.create({
                  data: {
                    orderId,
                    actorId: userId,
                    type: OrderEventType.OTP_LOCKED,
                    reason: 'Maximum OTP attempts exceeded',
                  },
                });
              }

              return {
                invalidOtp: true,
                isLocked,
              };
            }

            if (delivery.order.items.length === 0) {
              throw new ConflictException('Order has no items');
            }

            const salesItems: {
              productId: number;
              batchId: number;
              quantity: number;
              unitPrice: Prisma.Decimal;
            }[] = [];

            for (const item of delivery.order.items) {
              const allocations = item.allocations;

              if (
                allocations.length === 0 ||
                allocations.some(
                  (allocation) =>
                    allocation.status !== AllocationStatus.RESERVED ||
                    allocation.damagedQuantity > 0 ||
                    allocation.inventory.branchId !== delivery.order.branchId ||
                    allocation.inventory.batch.productId !== item.productId,
                )
              ) {
                throw new ConflictException(
                  'Order contains invalid inventory allocations',
                );
              }

              const allocatedQuantity = allocations.reduce(
                (total, allocation) => total + allocation.quantity,
                0,
              );

              if (allocatedQuantity !== item.quantity) {
                throw new ConflictException(
                  'Allocated quantity does not match order quantity',
                );
              }

              for (const allocation of allocations) {
                const existingItem = salesItems.find(
                  (salesItem) =>
                    salesItem.productId === item.productId &&
                    salesItem.batchId === allocation.inventory.batchId,
                );

                if (existingItem) {
                  existingItem.quantity += allocation.quantity;
                } else {
                  salesItems.push({
                    productId: item.productId,
                    batchId: allocation.inventory.batchId,
                    quantity: allocation.quantity,
                    unitPrice: item.unitPrice,
                  });
                }
              }
            }

            const sale = await tx.sales.create({
              data: {
                userId: delivery.order.userId,
                createdById: userId,
                branchId: delivery.order.branchId,
                orderId,
                invoiceNumber: `DEL-${delivery.order.orderNumber}`,
                status: SalesStatus.COMPLETED,
                subTotal: delivery.order.subtotal,
                deliveryFee: delivery.order.deliveryFee,
                discountAmount: delivery.order.discountAmount,
                totalAmount: delivery.order.totalAmount,
              },
            });

            await tx.salesItem.createMany({
              data: salesItems.map((item) => ({
                salesId: sale.id,
                productId: item.productId,
                batchId: item.batchId,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
              })),
            });

            for (const item of delivery.order.items) {
              for (const allocation of item.allocations) {
                const updatedInventory = await tx.$queryRaw<
                  { id: number; quantity: number }[]
                >`
                UPDATE "Inventory"
                SET
                  "quantity" = "quantity" - ${allocation.quantity},
                  "reservedQuantity" = "reservedQuantity" - ${allocation.quantity}
                WHERE
                  "id" = ${allocation.inventoryId}
                  AND "branchId" = ${delivery.order.branchId}
                  AND "quantity" >= ${allocation.quantity}
                  AND "reservedQuantity" >= ${allocation.quantity}
                RETURNING "id", "quantity";
              `;

                if (updatedInventory.length === 0) {
                  throw new ConflictException(
                    'Inventory quantity or reservation is insufficient',
                  );
                }

                const inventory = updatedInventory[0];

                await tx.stockMovement.create({
                  data: {
                    inventoryId: inventory.id,
                    saleId: sale.id,
                    createdById: userId,
                    type: StockMovementType.SALE,
                    quantity: allocation.quantity,
                    quantityBefore: inventory.quantity + allocation.quantity,
                    quantityAfter: inventory.quantity,
                  },
                });

                await tx.orderItemAllocation.update({
                  where: { id: allocation.id },
                  data: {
                    status: AllocationStatus.CONSUMED,
                    consumedAt: now,
                  },
                });
              }
            }

            await tx.delivery.update({
              where: { id: delivery.id },
              data: {
                status: DeliveryStatus.DELIVERED,
                completedAt: now,
                otpHash: null,
                otpVerifiedAt: now,
                confirmationMethod: ConfirmationMethod.OTP,
                confirmedById: userId,
                confirmedAt: now,
              },
            });

            await tx.order.update({
              where: { id: orderId },
              data: {
                status: OrderStatus.DELIVERED,
                deliveredAt: now,
              },
            });

            await this.markTripReturningWhenStopsFinished(tx, delivery.trip.id);

            await tx.orderEvent.create({
              data: {
                orderId,
                actorId: userId,
                type: OrderEventType.STATUS_CHANGED,
                fromValue: OrderStatus.OUT_FOR_DELIVERY,
                toValue: OrderStatus.DELIVERED,
                reason: 'Delivery confirmed successfully using OTP',
              },
            });

            await this.notificationsService.notifyOrderDelivered(tx, {
              id: orderId,
              orderNumber: delivery.order.orderNumber,
              userId: delivery.order.userId,
            });

            return {
              invalidOtp: false,
              message: 'Delivery confirmed successfully',
              orderId,
              saleId: sale.id,
              invoiceNumber: sale.invoiceNumber,
              deliveredAt: now,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );

        if (result.invalidOtp) {
          if (result.isLocked) {
            throw new UnauthorizedException(
              'Maximum OTP attempts exceeded. OTP has been locked',
            );
          }

          throw new UnauthorizedException('Invalid OTP');
        }

        return result;
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          throw new ConflictException(
            'A sale already exists for this order or invoice number',
          );
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  async failDelivery(userId: number, orderId: number, dto: FailDeliveryDto) {
    const driver = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: {
            isActive: true,
          },
        },
        jobTitles: {
          where: {
            endedAt: null,
            jobTitle: {
              name: 'DELIVERY_AGENT',
              isActive: true,
            },
          },
          select: { id: true },
        },
      },
    });

    if (
      !driver ||
      !driver.isActive ||
      !driver.role.isActive ||
      driver.jobTitles.length === 0
    ) {
      throw new ForbiddenException('You are not an active delivery agent');
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const delivery = await tx.delivery.findUnique({
              where: { orderId },
              include: {
                trip: true,
                order: true,
              },
            });

            if (!delivery) {
              throw new NotFoundException('Delivery not found');
            }

            if (!delivery.trip || delivery.trip.driverId !== userId) {
              throw new ForbiddenException(
                'This delivery is not assigned to you',
              );
            }

            if (delivery.trip.status !== DeliveryTripStatus.IN_PROGRESS) {
              throw new ConflictException('Trip is not in progress');
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: delivery.trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (delivery.status !== DeliveryStatus.PICKED_UP) {
              throw new ConflictException(
                'Only picked up deliveries can be marked as failed',
              );
            }

            if (delivery.order.status !== OrderStatus.OUT_FOR_DELIVERY) {
              throw new ConflictException('Order is not out for delivery');
            }

            const now = new Date();

            const updatedDelivery = await tx.delivery.update({
              where: { id: delivery.id },
              data: {
                status: DeliveryStatus.FAILED,
                failureReason: dto.reason,
                failureNotes: dto.notes?.trim() || null,
                failedAt: now,
                otpHash: null,
                otpExpiresAt: null,
              },
            });

            await tx.order.update({
              where: { id: orderId },
              data: {
                status: OrderStatus.RETURNING,
              },
            });

            await tx.orderEvent.create({
              data: {
                orderId,
                actorId: userId,
                type: OrderEventType.DELIVERY_FAILED,
                fromValue: OrderStatus.OUT_FOR_DELIVERY,
                toValue: OrderStatus.RETURNING,
                reason: [`Delivery failed: ${dto.reason}`, dto.notes?.trim()]
                  .filter(Boolean)
                  .join(' - '),
              },
            });

            await this.notificationsService.notifyDeliveryFailed(tx, {
              id: orderId,
              orderNumber: delivery.order.orderNumber,
              userId: delivery.order.userId,
            });

            return {
              message: 'Delivery marked as failed successfully',
              delivery: updatedDelivery,
              order: {
                id: orderId,
                status: OrderStatus.RETURNING,
              },
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  async returnTripToBranch(userId: number, tripId: number) {
    const driver = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: { isActive: true },
        },
        jobTitles: {
          where: {
            endedAt: null,
            jobTitle: {
              name: 'DELIVERY_AGENT',
              isActive: true,
            },
          },
          select: { id: true },
        },
      },
    });

    if (
      !driver ||
      !driver.isActive ||
      !driver.role.isActive ||
      driver.jobTitles.length === 0
    ) {
      throw new ForbiddenException('You are not an active delivery agent');
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const trip = await tx.deliveryTrip.findUnique({
              where: { id: tripId },
              include: {
                deliveries: {
                  select: {
                    id: true,
                    status: true,
                    order: {
                      select: {
                        id: true,
                        status: true,
                      },
                    },
                  },
                },
              },
            });

            if (!trip) {
              throw new NotFoundException('Delivery trip not found');
            }

            if (trip.driverId !== userId) {
              throw new ForbiddenException('This trip is not assigned to you');
            }

            if (trip.status !== DeliveryTripStatus.IN_PROGRESS) {
              throw new ConflictException('Trip is not in progress');
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (
              trip.deliveries.length === 0 ||
              trip.deliveries.some(
                (delivery) =>
                  delivery.status === DeliveryStatus.ASSIGNED ||
                  delivery.status === DeliveryStatus.PICKED_UP,
              )
            ) {
              throw new ConflictException(
                'All deliveries must be completed or failed before returning',
              );
            }

            const updatedTrip = await tx.deliveryTrip.update({
              where: { id: tripId },
              data: {
                status: DeliveryTripStatus.RETURNING,
              },
              include: {
                deliveries: {
                  orderBy: { stopOrder: 'asc' },
                  select: {
                    id: true,
                    orderId: true,
                    status: true,
                  },
                },
              },
            });

            return {
              message: 'Trip marked as returning to branch',
              trip: updatedTrip,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  async receiveReturn(userId: number, orderId: number) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const receiver = await tx.user.findUnique({
              where: { id: userId },
              select: {
                id: true,
                isActive: true,
                role: {
                  select: { isActive: true, name: true },
                },
              },
            });

            if (!receiver || !receiver.isActive || !receiver.role.isActive) {
              throw new ForbiddenException('User is inactive or unavailable');
            }

            const delivery = await tx.delivery.findUnique({
              where: { orderId },
              include: {
                trip: true,
                order: {
                  include: {
                    items: {
                      include: {
                        allocations: {
                          include: {
                            inventory: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            });

            if (!delivery) {
              throw new NotFoundException('Delivery not found');
            }

            if (!delivery.trip) {
              throw new ConflictException('Delivery has no assigned trip');
            }

            if (delivery.trip.driverId === userId) {
              throw new ForbiddenException(
                'The delivery driver cannot receive their own returned delivery',
              );
            }

            if (delivery.trip.status !== DeliveryTripStatus.RETURNING) {
              throw new ConflictException('Trip is not returning to branch');
            }

            if (receiver.role.name !== 'COMPANY_OWNER') {
              const assignment = await tx.userBranch.findFirst({
                where: {
                  userId,
                  branchId: delivery.trip.branchId,
                  endedAt: null,
                  isOnDuty: true,
                  user: {
                    isActive: true,
                    role: {
                      isActive: true,
                    },
                  },
                },
              });

              if (!assignment) {
                throw new ForbiddenException(
                  'You are not on duty at this branch',
                );
              }
            }

            if (delivery.status !== DeliveryStatus.FAILED) {
              throw new ConflictException('Delivery is not marked as failed');
            }

            if (delivery.order.status !== OrderStatus.RETURNING) {
              throw new ConflictException('Order is not returning');
            }

            const allocations = delivery.order.items.flatMap(
              (item) => item.allocations,
            );

            if (
              allocations.length === 0 ||
              allocations.some(
                (allocation) =>
                  allocation.status !== AllocationStatus.RESERVED ||
                  allocation.inventory.branchId !== delivery.trip!.branchId ||
                  allocation.inventory.quantity < allocation.quantity ||
                  allocation.inventory.reservedQuantity < allocation.quantity,
              )
            ) {
              throw new ConflictException(
                'Order contains invalid inventory allocations',
              );
            }

            const now = new Date();

            const updatedDelivery = await tx.delivery.update({
              where: { id: delivery.id },
              data: {
                status: DeliveryStatus.RETURNED,
                returnedAt: now,
                returnReceivedById: userId,
              },
            });

            await tx.orderEvent.create({
              data: {
                orderId,
                actorId: userId,
                type: OrderEventType.RETURN_RECEIVED,
                fromValue: DeliveryStatus.FAILED,
                toValue: DeliveryStatus.RETURNED,
                reason: 'Returned products received at branch',
              },
            });

            await this.notificationsService.notifyReturnReceived(tx, {
              id: orderId,
              orderNumber: delivery.order.orderNumber,
              userId: delivery.order.userId,
            });

            return {
              message: 'Returned products received successfully',
              delivery: updatedDelivery,
              orderId,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  async inspectReturn(userId: number, orderId: number, dto: InspectReturnDto) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const employee = await tx.user.findUnique({
              where: { id: userId },
              select: {
                id: true,
                isActive: true,
                role: { select: { isActive: true, name: true } },
              },
            });

            if (!employee || !employee.isActive || !employee.role.isActive) {
              throw new ForbiddenException('User is inactive or unavailable');
            }

            const delivery = await tx.delivery.findUnique({
              where: { orderId },
              include: {
                trip: true,
                order: {
                  include: {
                    items: {
                      include: {
                        allocations: {
                          include: { inventory: true },
                        },
                      },
                    },
                  },
                },
              },
            });

            if (!delivery) {
              throw new NotFoundException('Delivery not found');
            }

            if (!delivery.trip) {
              throw new ConflictException('Delivery has no assigned trip');
            }

            if (delivery.trip.driverId === userId) {
              throw new ForbiddenException(
                'The delivery driver cannot inspect their own returned delivery',
              );
            }

            if (
              delivery.status !== DeliveryStatus.RETURNED ||
              delivery.order.status !== OrderStatus.RETURNING ||
              delivery.trip.status !== DeliveryTripStatus.RETURNING
            ) {
              throw new ConflictException(
                'Delivery is not ready for inspection',
              );
            }

            if (employee.role.name !== 'COMPANY_OWNER') {
              const assignment = await tx.userBranch.findFirst({
                where: {
                  userId,
                  branchId: delivery.trip.branchId,
                  endedAt: null,
                  isOnDuty: true,
                  user: {
                    isActive: true,
                    role: { isActive: true },
                  },
                },
              });

              if (!assignment) {
                throw new ForbiddenException(
                  'You are not on duty at this branch',
                );
              }
            }

            const allocations = delivery.order.items.flatMap(
              (item) => item.allocations,
            );

            if (allocations.length === 0) {
              throw new ConflictException('Order has no inventory allocations');
            }

            if (
              dto.items.length !== allocations.length ||
              new Set(dto.items.map((item) => item.allocationId)).size !==
                dto.items.length
            ) {
              throw new BadRequestException(
                'Every allocation must be inspected exactly once',
              );
            }

            const inspectionMap = new Map(
              dto.items.map((item) => [item.allocationId, item]),
            );

            for (const allocation of allocations) {
              const inspection = inspectionMap.get(allocation.id);

              if (
                !inspection ||
                allocation.status !== AllocationStatus.RESERVED ||
                allocation.inventory.branchId !== delivery.trip.branchId ||
                allocation.inventory.reservedQuantity < allocation.quantity ||
                inspection.damagedQuantity > allocation.quantity
              ) {
                throw new ConflictException(
                  'Invalid allocation or inspection quantity',
                );
              }
            }

            const now = new Date();

            for (const allocation of allocations) {
              const inspection = inspectionMap.get(allocation.id)!;
              const damagedQuantity = inspection.damagedQuantity;

              const updatedInventory = await tx.$queryRaw<
                { id: number; quantity: number }[]
              >`
              UPDATE "Inventory"
              SET
                "quantity" = "quantity" - ${damagedQuantity},
                "reservedQuantity" = "reservedQuantity" - ${allocation.quantity}
              WHERE
                "id" = ${allocation.inventoryId}
                AND "branchId" = ${delivery.trip.branchId}
                AND "quantity" >= ${damagedQuantity}
                AND "reservedQuantity" >= ${allocation.quantity}
              RETURNING "id", "quantity"
            `;

              if (updatedInventory.length === 0) {
                throw new ConflictException('Inventory update failed');
              }

              await tx.orderItemAllocation.update({
                where: { id: allocation.id },
                data: {
                  status: AllocationStatus.RELEASED,
                  releasedAt: now,
                  damagedQuantity,
                  inspectedAt: now,
                  inspectedById: userId,
                  inspectionNotes: inspection.notes,
                },
              });

              if (damagedQuantity > 0) {
                await tx.stockMovement.create({
                  data: {
                    inventoryId: allocation.inventoryId,
                    createdById: userId,
                    type: StockMovementType.DAMAGED,
                    quantity: damagedQuantity,
                    quantityBefore:
                      updatedInventory[0].quantity + damagedQuantity,
                    quantityAfter: updatedInventory[0].quantity,
                  },
                });
              }

              const goodQuantity = allocation.quantity - damagedQuantity;

              await tx.orderEvent.create({
                data: {
                  orderId,
                  allocationId: allocation.id,
                  actorId: userId,
                  type: OrderEventType.INSPECTION_RESULT,
                  fromValue: AllocationStatus.RESERVED,
                  toValue: AllocationStatus.RELEASED,
                  reason: `Good: ${goodQuantity}, Damaged: ${damagedQuantity}. ${inspection.notes ?? ''}`,
                },
              });
            }

            const updatedOrder = await tx.order.update({
              where: { id: orderId },
              data: {
                status: OrderStatus.CANCELLED,
                cancellationReason: OrderCancellationReason.DELIVERY_FAILED,
                cancelledAt: now,
              },
            });

            await tx.orderEvent.create({
              data: {
                orderId,
                actorId: userId,
                type: OrderEventType.STATUS_CHANGED,
                fromValue: OrderStatus.RETURNING,
                toValue: OrderStatus.CANCELLED,
                reason: 'Returned products inspected and order cancelled',
              },
            });

            await this.notificationsService.notifyOrderCancelled(tx, {
              id: orderId,
              orderNumber: delivery.order.orderNumber,
              userId: delivery.order.userId,
            });

            return {
              message: 'Returned products inspected successfully',
              order: updatedOrder,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  private async markTripReturningWhenStopsFinished(
    tx: Prisma.TransactionClient,
    tripId: number,
  ) {
    const trip = await tx.deliveryTrip.findUnique({
      where: { id: tripId },
      select: {
        status: true,
        deliveries: {
          select: {
            status: true,
            order: { select: { paymentStatus: true } },
          },
        },
      },
    });

    if (!trip || trip.status !== DeliveryTripStatus.IN_PROGRESS || trip.deliveries.length === 0) {
      return;
    }

    const allStopsFinished = trip.deliveries.every((delivery) => {
      if (delivery.status === DeliveryStatus.DELIVERED) {
        return delivery.order.paymentStatus === PaymentStatus.COLLECTED;
      }

      return delivery.status === DeliveryStatus.FAILED || delivery.status === DeliveryStatus.RETURNED;
    });

    if (!allStopsFinished) {
      return;
    }

    await tx.deliveryTrip.updateMany({
      where: { id: tripId, status: DeliveryTripStatus.IN_PROGRESS },
      data: { status: DeliveryTripStatus.RETURNING },
    });
  }

  async collectCash(userId: number, orderId: number) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const driver = await tx.user.findUnique({
              where: { id: userId },
              select: {
                id: true,
                isActive: true,
                role: {
                  select: { isActive: true },
                },
                jobTitles: {
                  where: {
                    endedAt: null,
                    jobTitle: {
                      name: 'DELIVERY_AGENT',
                      isActive: true,
                    },
                  },
                  select: { id: true },
                },
              },
            });

            if (
              !driver ||
              !driver.isActive ||
              !driver.role.isActive ||
              driver.jobTitles.length === 0
            ) {
              throw new ForbiddenException(
                'You are not an active delivery agent',
              );
            }

            const delivery = await tx.delivery.findUnique({
              where: { orderId },
              include: {
                trip: true,
                order: true,
              },
            });

            if (!delivery) {
              throw new NotFoundException('Delivery not found');
            }

            if (!delivery.trip) {
              throw new ConflictException('Delivery has no assigned trip');
            }

            if (delivery.trip.driverId !== userId) {
              throw new ForbiddenException(
                'You are not assigned to this trip',
              );
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: delivery.trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (
              delivery.status !== DeliveryStatus.DELIVERED ||
              delivery.order.status !== OrderStatus.DELIVERED
            ) {
              throw new ConflictException('Order has not been delivered');
            }

            if (
              delivery.order.paymentMethod !== PaymentMethod.CASH_ON_DELIVERY
            ) {
              throw new ConflictException(
                'Order does not use cash on delivery',
              );
            }

            if (
              delivery.order.paymentStatus !== PaymentStatus.PENDING ||
              delivery.cashCollectedAt !== null ||
              delivery.cashCollectedAmount !== null
            ) {
              throw new ConflictException('Payment has already been collected');
            }

            if (delivery.trip.status !== DeliveryTripStatus.IN_PROGRESS) {
              throw new ConflictException('Trip is not in progress');
            }

            const now = new Date();

            const updatedDelivery = await tx.delivery.updateMany({
              where: {
                id: delivery.id,
                cashCollectedAt: null,
                cashCollectedAmount: null,
              },
              data: {
                cashCollectedAmount: delivery.order.totalAmount,
                cashCollectedAt: now,
              },
            });

            if (updatedDelivery.count !== 1) {
              throw new ConflictException('Payment has already been collected');
            }

            const updatedOrder = await tx.order.updateMany({
              where: {
                id: orderId,
                paymentStatus: PaymentStatus.PENDING,
              },
              data: {
                paymentStatus: PaymentStatus.COLLECTED,
              },
            });

            if (updatedOrder.count !== 1) {
              throw new ConflictException('Payment has already been collected');
            }

            await this.markTripReturningWhenStopsFinished(tx, delivery.trip.id);

            await tx.orderEvent.create({
              data: {
                orderId,
                actorId: userId,
                type: OrderEventType.CASH_COLLECTED,
                reason: `Cash collected: ${delivery.order.totalAmount}`,
              },
            });

            await this.notificationsService.notifyPaymentCollected(tx, {
              id: orderId,
              orderNumber: delivery.order.orderNumber,
              userId: delivery.order.userId,
              amount: delivery.order.totalAmount,
            });

            return {
              message: 'Cash collected successfully',
              amount: delivery.order.totalAmount,
              collectedAt: now,
              orderId,
              paymentStatus: PaymentStatus.COLLECTED,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }
  async completeTrip(userId: number, tripId: number) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const driver = await tx.user.findUnique({
              where: { id: userId },
              select: {
                id: true,
                isActive: true,
                role: {
                  select: { isActive: true },
                },
                jobTitles: {
                  where: {
                    endedAt: null,
                    jobTitle: {
                      name: 'DELIVERY_AGENT',
                      isActive: true,
                    },
                  },
                  select: { id: true },
                },
              },
            });

            if (
              !driver ||
              !driver.isActive ||
              !driver.role.isActive ||
              driver.jobTitles.length === 0
            ) {
              throw new ForbiddenException(
                'You are not an active delivery agent',
              );
            }

            const trip = await tx.deliveryTrip.findUnique({
              where: { id: tripId },
              include: {
                deliveries: {
                  include: {
                    order: {
                      include: {
                        items: {
                          include: {
                            allocations: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            });

            if (!trip) {
              throw new NotFoundException('Trip not found');
            }

            if (trip.driverId !== userId) {
              throw new ForbiddenException('You are not assigned to this trip');
            }

            if (trip.status !== DeliveryTripStatus.RETURNING) {
              throw new ConflictException('Trip is not returning to branch');
            }

            const assignment = await tx.userBranch.findFirst({
              where: {
                userId,
                branchId: trip.branchId,
                endedAt: null,
                isOnDuty: true,
              },
            });

            if (!assignment) {
              throw new ForbiddenException(
                'You are not on duty at this branch',
              );
            }

            if (trip.deliveries.length === 0) {
              throw new ConflictException('Trip has no deliveries');
            }

            for (const delivery of trip.deliveries) {
              if (delivery.status === DeliveryStatus.DELIVERED) {
                if (
                  delivery.order.status !== OrderStatus.DELIVERED ||
                  delivery.order.paymentStatus !== PaymentStatus.COLLECTED ||
                  delivery.cashCollectedAt === null ||
                  delivery.cashCollectedAmount === null
                ) {
                  throw new ConflictException(
                    `Delivery ${delivery.id} requires cash collection`,
                  );
                }

                continue;
              }

              if (delivery.status === DeliveryStatus.RETURNED) {
                if (delivery.order.status !== OrderStatus.CANCELLED) {
                  throw new ConflictException(
                    `Delivery ${delivery.id} order is not cancelled`,
                  );
                }

                const allocations = delivery.order.items.flatMap(
                  (item) => item.allocations,
                );

                if (
                  allocations.length === 0 ||
                  allocations.some(
                    (allocation) =>
                      allocation.status !== AllocationStatus.RELEASED ||
                      allocation.inspectedAt === null ||
                      allocation.inspectedById === null,
                  )
                ) {
                  throw new ConflictException(
                    `Delivery ${delivery.id} requires return inspection`,
                  );
                }

                continue;
              }

              throw new ConflictException(
                `Delivery ${delivery.id} is not finalized`,
              );
            }

            const now = new Date();

            const updatedTrip = await tx.deliveryTrip.updateMany({
              where: {
                id: tripId,
                driverId: userId,
                status: DeliveryTripStatus.RETURNING,
              },
              data: {
                status: DeliveryTripStatus.COMPLETED,
                completedAt: now,
              },
            });

            if (updatedTrip.count !== 1) {
              throw new ConflictException('Trip has already been completed');
            }

            return {
              message: 'Trip completed successfully',
              tripId,
              status: DeliveryTripStatus.COMPLETED,
              completedAt: now,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (this.isWriteConflict(error) && attempt < 3) {
          continue;
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }
}
