import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';

import {
  AllocationStatus,
  DeliveryType,
  OrderEventType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '../generated/prisma/client.js';

import { Clock } from '../common/clock.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { CheckoutDto } from './dto/checkout.dto.js';

@Injectable()
export class CheckoutService {
  private readonly maxAttempts = 3;
  private readonly minShelfLifeDays = 30;
  private readonly lastOrderBeforeCloseMin = 30;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly clock: Clock,
  ) {}

  /**
   * Postgres serialization failures arrive as P2034, and Prisma 7 with the pg
   * adapter also reports them as P2010 carrying a TransactionWriteConflict
   * driver adapter error (SQLSTATE 40001). Both are retryable.
   */
  private isWriteConflict(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      return false;
    }

    if (error.code === 'P2034') {
      return true;
    }

    if (error.code !== 'P2010') {
      return false;
    }

    const meta = error.meta as Record<string, unknown> | undefined;

    if (!meta) {
      return false;
    }

    const kinds: string[] = [];
    const collect = (value: unknown) => {
      if (!value || typeof value !== 'object') {
        return;
      }

      const kind = (value as { kind?: unknown }).kind;

      if (typeof kind === 'string') {
        kinds.push(kind);
      }

      collect((value as { cause?: unknown }).cause);
    };

    collect(meta.driverAdapterError);
    collect(meta);

    if (kinds.includes('TransactionWriteConflict')) {
      return true;
    }

    try {
      return JSON.stringify(meta).includes('TransactionWriteConflict');
    } catch {
      return false;
    }
  }

  private createDtoHash(dto: CheckoutDto) {
    const request = {
      addressId: dto.addressId,
      service: dto.service,
      recipientName: dto.recipientName.trim(),
      recipientPhone: dto.recipientPhone.trim(),
      customerNotes: dto.customerNotes?.trim() ?? null,
    };

    return createHash('sha256').update(JSON.stringify(request)).digest('hex');
  }

  private createRequestHash(
    dto: CheckoutDto,
    cart: {
      branchId: number;
      items: { productId: number; quantity: number }[];
    },
  ) {
    const cartSnapshot = {
      branchId: cart.branchId,
      items: [...cart.items]
        .sort((a, b) => a.productId - b.productId)
        .map(({ productId, quantity }) => ({
          productId,
          quantity,
        })),
    };

    const cartHash = createHash('sha256')
      .update(JSON.stringify(cartSnapshot))
      .digest('hex');

    return `${this.createDtoHash(dto)}:${cartHash}`;
  }

  private validateIdempotencyRequest(
    storedHash: string,
    dto: CheckoutDto,
    cart?: {
      branchId: number;
      items: { productId: number; quantity: number }[];
    } | null,
  ) {
    const [storedDtoHash] = storedHash.split(':');

    if (storedDtoHash !== this.createDtoHash(dto)) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different checkout data',
      );
    }

    // Cart empty means this is most likely a retry
    // of an already completed checkout.
    if (!cart || cart.items.length === 0) {
      return;
    }

    const currentHash = this.createRequestHash(dto, cart);

    if (storedHash !== currentHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different cart data',
      );
    }
  }
  private getCairoDateParts(date: Date) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);

    const values = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );

    return {
      date: `${values.year}-${values.month}-${values.day}`,
      minutes: Number(values.hour) * 60 + Number(values.minute),
    };
  }

  private async checkBranchAvailability(
    tx: Prisma.TransactionClient,
    branchId: number,
    now: Date,
    maxMinutes: number,
  ) {
    const { date, minutes } = this.getCairoDateParts(now);

    const dateValue = new Date(`${date}T00:00:00.000Z`);
    const dayOfWeek = dateValue.getUTCDay();

    const dateSchedule = await tx.branchSchedule.findMany({
      where: {
        branchId,
        date: dateValue,
      },
    });

    const schedules =
      dateSchedule.length > 0
        ? dateSchedule
        : await tx.branchSchedule.findMany({
            where: {
              branchId,
              dayOfWeek,
              date: null,
            },
          });

    const isOpen = schedules.some(
      (schedule) =>
        !schedule.isClosed &&
        schedule.opensAtMinutes !== null &&
        schedule.closesAtMinutes !== null &&
        minutes >= schedule.opensAtMinutes &&
        minutes < schedule.closesAtMinutes,
    );

    if (!isOpen) {
      throw new BadRequestException('Branch is currently closed');
    }

    const currentSchedule = schedules.find(
      (schedule) =>
        !schedule.isClosed &&
        schedule.opensAtMinutes !== null &&
        schedule.closesAtMinutes !== null &&
        minutes >= schedule.opensAtMinutes &&
        minutes < schedule.closesAtMinutes,
    );

    if (!currentSchedule?.closesAtMinutes) {
      throw new BadRequestException('Branch closing time is unavailable');
    }

    const remainingMinutes = currentSchedule.closesAtMinutes - minutes;
    const requiredMinutes = Math.max(this.lastOrderBeforeCloseMin, maxMinutes);

    if (remainingMinutes < requiredMinutes) {
      throw new BadRequestException(
        'Not enough time remaining before branch closing',
      );
    }
  }

  private async countAvailableDrivers(
    tx: Prisma.TransactionClient,
    branchId: number,
  ) {
    const drivers = await tx.userBranch.findMany({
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

  async checkout(userId: number, idempotencyKey: string, dto: CheckoutDto) {
    if (!idempotencyKey?.trim()) {
      throw new BadRequestException('Idempotency-Key header is required');
    }

    if (idempotencyKey.length > 255) {
      throw new BadRequestException('Idempotency-Key is too long');
    }

    if (dto.service === DeliveryType.SCHEDULED) {
      throw new BadRequestException(
        'Scheduled delivery is not available for online orders yet',
      );
    }

    if (dto.service === DeliveryType.SUPER_EXPRESS) {
      throw new BadRequestException(
        'Super express delivery is not available for online orders yet',
      );
    }

    if (
      dto.service !== DeliveryType.STANDARD &&
      dto.service !== DeliveryType.EXPRESS
    ) {
      throw new BadRequestException(
        'Only STANDARD and EXPRESS services are currently supported',
      );
    }

    const orderInclude = {
      items: {
        include: {
          allocations: true,
        },
      },
      events: true,
    } satisfies Prisma.OrderInclude;

    // First idempotency check.
    const existingOrder = await this.prisma.order.findUnique({
      where: {
        userId_idempotencyKey: {
          userId,
          idempotencyKey,
        },
      },
      include: orderInclude,
    });

    if (existingOrder) {
      const currentCart = await this.prisma.cart.findUnique({
        where: { userId },
        include: { items: true },
      });

      this.validateIdempotencyRequest(
        existingOrder.requestHash,
        dto,
        currentCart,
      );

      return existingOrder;
    }

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            // Check for a concurrent checkout using the same key.
            const repeatedOrder = await tx.order.findUnique({
              where: {
                userId_idempotencyKey: {
                  userId,
                  idempotencyKey,
                },
              },
            });

            const cart = await tx.cart.findUnique({
              where: { userId },
              include: {
                items: {
                  include: {
                    product: true,
                  },
                },
              },
            });

            // Handle concurrent/repeated requests before
            // checking whether the cart is empty.
            if (repeatedOrder) {
              this.validateIdempotencyRequest(
                repeatedOrder.requestHash,
                dto,
                cart,
              );

              return tx.order.findUnique({
                where: { id: repeatedOrder.id },
                include: orderInclude,
              });
            }

            if (!cart || cart.items.length === 0) {
              throw new BadRequestException('Your cart is empty');
            }

            const requestHash = this.createRequestHash(dto, cart);

            const address = await tx.userAddress.findFirst({
              where: {
                id: dto.addressId,
                userId,
                zone: {
                  isActive: true,
                },
              },
              include: {
                zone: true,
              },
            });

            if (!address) {
              throw new NotFoundException('Active delivery address not found');
            }

            const branch = await tx.branch.findFirst({
              where: {
                id: cart.branchId,
                isActive: true,
                deliveryEnabled: true,
              },
            });

            if (!branch) {
              throw new BadRequestException(
                'The selected branch is not available for delivery',
              );
            }

            const branchZoneRate = await tx.branchZoneRate.findFirst({
              where: {
                branchId: branch.id,
                zoneId: address.zoneId,
                service: dto.service,
                isActive: true,
              },
            });

            if (!branchZoneRate) {
              throw new BadRequestException(
                'This branch does not provide the selected delivery service to this address',
              );
            }

            if (
              branchZoneRate.minMinutes === null ||
              branchZoneRate.maxMinutes === null
            ) {
              throw new BadRequestException(
                'Delivery time is not configured for this service',
              );
            }

            const now = this.clock.now();

            await this.checkBranchAvailability(
              tx,
              branch.id,
              now,
              branchZoneRate.maxMinutes,
            );

            if (dto.service === DeliveryType.EXPRESS) {
              const availableDrivers = await this.countAvailableDrivers(
                tx,
                branch.id,
              );

              if (availableDrivers < 1) {
                throw new BadRequestException(
                  'No delivery driver is currently available for EXPRESS service',
                );
              }
            }

            // Validate products and get current branch prices.
            const productIds = cart.items.map((item) => item.productId);

            const branchProducts = await tx.branchProduct.findMany({
              where: {
                branchId: branch.id,
                productId: {
                  in: productIds,
                },
                isAvailable: true,
                product: {
                  isActive: true,
                },
              },
              include: {
                product: true,
              },
            });

            const prescriptionProducts = branchProducts.filter(
              (branchProduct) => branchProduct.product.requiresPrescription,
            );

            if (prescriptionProducts.length > 0) {
              throw new BadRequestException(
                'Prescription-only products cannot be ordered online yet. Remove them from the cart to continue.',
              );
            }

            if (branchProducts.length !== cart.items.length) {
              throw new BadRequestException(
                'One or more cart products are no longer available for online ordering',
              );
            }

            const branchProductMap = new Map(
              branchProducts.map((item) => [item.productId, item]),
            );

            const subtotal = cart.items.reduce((total, item) => {
              const branchProduct = branchProductMap.get(item.productId);

              if (!branchProduct) {
                throw new BadRequestException(
                  `Product ${item.productId} is unavailable`,
                );
              }

              return total.add(
                new Prisma.Decimal(branchProduct.sellingPrice).mul(
                  item.quantity,
                ),
              );
            }, new Prisma.Decimal(0));

            const deliveryFee = new Prisma.Decimal(branchZoneRate.fee);
            const discountAmount = new Prisma.Decimal(0);
            const totalAmount = subtotal.add(deliveryFee).sub(discountAmount);

            const estimatedDeliveryAt = new Date(
              now.getTime() + branchZoneRate.maxMinutes * 60_000,
            );

            const minimumExpiryDate = new Date(estimatedDeliveryAt);

            minimumExpiryDate.setDate(
              minimumExpiryDate.getDate() + this.minShelfLifeDays,
            );

            const prepareFromAt = now;

            const prepareByAt = new Date(
              now.getTime() +
                (dto.service === DeliveryType.STANDARD ? 30 : 10) * 60_000,
            );

            const order = await tx.order.create({
              data: {
                orderNumber: `ORD-${randomUUID()}`,
                userId,
                branchId: branch.id,
                status: OrderStatus.PENDING,
                service: dto.service,
                paymentMethod: PaymentMethod.CASH_ON_DELIVERY,
                paymentStatus: PaymentStatus.PENDING,
                subtotal,
                deliveryFee,
                discountAmount,
                totalAmount,
                estimatedMinMinutes: branchZoneRate.minMinutes,
                estimatedMaxMinutes: branchZoneRate.maxMinutes,
                prepareFromAt,
                prepareByAt,
                recipientName: dto.recipientName.trim(),
                recipientPhone: dto.recipientPhone.trim(),
                customerNotes: dto.customerNotes?.trim(),
                addressSnapshot: {
                  zone: {
                    governorate: address.zone.governorate,
                    city: address.zone.city,
                    name: address.zone.name,
                  },
                  label: address.label,
                  street: address.street,
                  buildingNumber: address.buildingNumber,
                  floor: address.floor,
                  apartment: address.apartment,
                  landmark: address.landmark,
                  latitude: address.latitude.toString(),
                  longitude: address.longitude.toString(),
                },
                idempotencyKey,
                requestHash,
              },
            });

            for (const cartItem of cart.items) {
              const branchProduct = branchProductMap.get(cartItem.productId);

              if (!branchProduct) {
                throw new BadRequestException('Product is no longer available');
              }

              const orderItem = await tx.orderItem.create({
                data: {
                  orderId: order.id,
                  productId: cartItem.productId,
                  productNameSnapshot: cartItem.product.name,
                  quantity: cartItem.quantity,
                  unitPrice: branchProduct.sellingPrice,
                  totalPrice: new Prisma.Decimal(
                    branchProduct.sellingPrice,
                  ).mul(cartItem.quantity),
                },
              });

              // FEFO allocation.
              const inventories = await tx.inventory.findMany({
                where: {
                  branchId: branch.id,
                  quantity: {
                    gt: 0,
                  },
                  batch: {
                    productId: cartItem.productId,
                    expiryDate: {
                      gt: minimumExpiryDate,
                    },
                  },
                },
                include: {
                  batch: true,
                },
                orderBy: [
                  {
                    batch: {
                      expiryDate: 'asc',
                    },
                  },
                  {
                    id: 'asc',
                  },
                ],
              });

              let remainingQuantity = cartItem.quantity;

              for (const inventory of inventories) {
                if (remainingQuantity === 0) {
                  break;
                }

                const availableQuantity = Math.max(
                  inventory.quantity - inventory.reservedQuantity,
                  0,
                );

                if (availableQuantity === 0) {
                  continue;
                }

                const reservedQuantity = Math.min(
                  remainingQuantity,
                  availableQuantity,
                );

                // Atomic conditional reservation.
                const updatedInventory = await tx.$queryRaw<{ id: number }[]>`
                UPDATE "Inventory"
                SET "reservedQuantity" =
                  "reservedQuantity" + ${reservedQuantity}
                WHERE "id" = ${inventory.id}
                  AND ("quantity" - "reservedQuantity") >= ${reservedQuantity}
                RETURNING "id";
              `;

                if (updatedInventory.length === 0) {
                  throw new ConflictException(
                    'Stock changed during checkout. Please try again.',
                  );
                }

                await tx.orderItemAllocation.create({
                  data: {
                    orderItemId: orderItem.id,
                    inventoryId: inventory.id,
                    quantity: reservedQuantity,
                    status: AllocationStatus.RESERVED,
                  },
                });

                remainingQuantity -= reservedQuantity;
              }

              if (remainingQuantity > 0) {
                throw new BadRequestException(
                  `Insufficient online stock for ${cartItem.product.name}. Missing quantity: ${remainingQuantity}`,
                );
              }
            }

            await tx.orderEvent.create({
              data: {
                orderId: order.id,
                type: OrderEventType.STATUS_CHANGED,
                fromValue: null,
                toValue: OrderStatus.PENDING,
                reason: 'Order created successfully through checkout',
              },
            });

            await this.notificationsService.notifyOrderCreated(tx, {
              orderId: order.id,
              orderNumber: order.orderNumber,
              customerId: userId,
              branchId: branch.id,
              branchName: branch.name,
            });

            // Clear cart only after successful reservation.
            await tx.cartItem.deleteMany({
              where: {
                cartId: cart.id,
              },
            });

            return tx.order.findUnique({
              where: {
                id: order.id,
              },
              include: {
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
                events: true,
              },
            });
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          this.isWriteConflict(error) &&
          attempt < this.maxAttempts
        ) {
          continue;
        }

        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const repeatedOrder = await this.prisma.order.findUnique({
            where: {
              userId_idempotencyKey: {
                userId,
                idempotencyKey,
              },
            },
            include: orderInclude,
          });

          if (repeatedOrder) {
            const currentCart = await this.prisma.cart.findUnique({
              where: { userId },
              include: { items: true },
            });

            this.validateIdempotencyRequest(
              repeatedOrder.requestHash,
              dto,
              currentCart,
            );

            return repeatedOrder;
          }
        }

        throw error;
      }
    }

    throw new ConflictException(
      'Checkout could not be completed. Please try again.',
    );
  }
}
