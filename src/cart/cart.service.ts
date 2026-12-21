import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  onlineExpiryCutoff,
  sumAvailableQuantity,
} from '../inventory/availability.js';
import {
  isWriteConflictError,
  waitBeforeRetry,
  WRITE_CONFLICT_ATTEMPTS,
} from '../prisma/write-conflict.js';

import { AddCartItemDto } from './dto/add-cart-item.dto.js';
import { UpdateCartItemDto } from './dto/update-cart-item.dto.js';

@Injectable()
export class CartService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The cart cannot know which delivery service the customer will pick, so it
   * assumes the branch's slowest configured window. That keeps the cart from
   * accepting stock the checkout would refuse.
   */
  private async maxDeliveryMinutes(
    client: PrismaService | Prisma.TransactionClient,
    branchId: number,
  ): Promise<number> {
    const slowest = await client.branchZoneRate.aggregate({
      where: {
        branchId,
        isActive: true,
        maxMinutes: { not: null },
      },
      _max: { maxMinutes: true },
    });

    return slowest._max.maxMinutes ?? 0;
  }

  async findMyCart(userId: number) {
    return this.prisma.cart.findUnique({
      where: { userId },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
          },
        },
        items: {
          include: {
            product: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  async addItem(userId: number, dto: AddCartItemDto) {
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const [branch, product, branchProduct] = await Promise.all([
              tx.branch.findFirst({
                where: {
                  id: dto.branchId,
                  isActive: true,
                  deliveryEnabled: true,
                },
              }),
              tx.product.findFirst({
                where: {
                  id: dto.productId,
                  isActive: true,
                },
              }),
              tx.branchProduct.findFirst({
                where: {
                  branchId: dto.branchId,
                  productId: dto.productId,
                  isAvailable: true,
                },
              }),
            ]);

            if (!branch) {
              throw new NotFoundException('Active delivery branch not found');
            }

            if (!product) {
              throw new NotFoundException('Active product not found');
            }

            if (product.requiresPrescription) {
              throw new BadRequestException(
                'This product requires a prescription and cannot be ordered online yet',
              );
            }

            if (!branchProduct) {
              throw new BadRequestException(
                'This product is not available in this branch',
              );
            }

            let cart = await tx.cart.findUnique({
              where: { userId },
            });
            if (cart && cart.branchId !== dto.branchId) {
              const itemsCount = await tx.cartItem.count({
                where: { cartId: cart.id },
              });

              if (itemsCount > 0) {
                throw new ConflictException(
                  'Your cart contains items from another branch. Clear it first.',
                );
              }

              cart = await tx.cart.update({
                where: { id: cart.id },
                data: { branchId: dto.branchId },
              });
            }

            if (!cart) {
              cart = await tx.cart.create({
                data: {
                  userId,
                  branchId: dto.branchId,
                },
              });
            }

            const existingItem = await tx.cartItem.findUnique({
              where: {
                cartId_productId: {
                  cartId: cart.id,
                  productId: dto.productId,
                },
              },
            });

            const requestedQuantity =
              (existingItem?.quantity ?? 0) + dto.quantity;

            const inventory = await tx.inventory.findMany({
              where: {
                branchId: dto.branchId,
                quantity: { gt: 0 },
                batch: {
                  productId: dto.productId,
                  expiryDate: {
                    gt: onlineExpiryCutoff(
                      new Date(),
                      await this.maxDeliveryMinutes(tx, dto.branchId),
                    ),
                  },
                },
              },
              select: {
                quantity: true,
                reservedQuantity: true,
              },
            });

            const availableQuantity = sumAvailableQuantity(inventory);

            if (requestedQuantity > availableQuantity) {
              throw new BadRequestException(
                `Only ${availableQuantity} units are available`,
              );
            }

            return tx.cartItem.upsert({
              where: {
                cartId_productId: {
                  cartId: cart.id,
                  productId: dto.productId,
                },
              },
              create: {
                cartId: cart.id,
                productId: dto.productId,
                quantity: dto.quantity,
              },
              update: {
                quantity: requestedQuantity,
              },
              include: {
                product: true,
              },
            });
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          isWriteConflictError(error) &&
          attempt < maxAttempts
        ) {
          await waitBeforeRetry(attempt);

          continue;
        }

        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          throw new ConflictException('Cart already exists. Please try again.');
        }

        throw error;
      }
    }
  }

  async updateItem(userId: number, itemId: number, dto: UpdateCartItemDto) {
    const item = await this.prisma.cartItem.findFirst({
      where: {
        id: itemId,
        cart: { userId },
      },
      include: {
        cart: true,
      },
    });

    if (!item) {
      throw new NotFoundException('Cart item not found');
    }
    const [branch, product, branchProduct] = await Promise.all([
      this.prisma.branch.findFirst({
        where: {
          id: item.cart.branchId,
          isActive: true,
          deliveryEnabled: true,
        },
      }),
      this.prisma.product.findFirst({
        where: {
          id: item.productId,
          isActive: true,
        },
      }),
      this.prisma.branchProduct.findFirst({
        where: {
          branchId: item.cart.branchId,
          productId: item.productId,
          isAvailable: true,
        },
      }),
    ]);

    if (!branch) {
      throw new BadRequestException(
        'This branch is not available for delivery',
      );
    }

    if (!product) {
      throw new BadRequestException('This product is not available');
    }

    if (!branchProduct) {
      throw new BadRequestException(
        'This product is not available in this branch',
      );
    }
    const inventory = await this.prisma.inventory.findMany({
      where: {
        branchId: item.cart.branchId,
        quantity: { gt: 0 },
        batch: {
          productId: item.productId,
          expiryDate: {
            gt: onlineExpiryCutoff(
              new Date(),
              await this.maxDeliveryMinutes(this.prisma, item.cart.branchId),
            ),
          },
        },
      },
      select: {
        quantity: true,
        reservedQuantity: true,
      },
    });

    const availableQuantity = sumAvailableQuantity(inventory);

    if (dto.quantity > availableQuantity) {
      throw new BadRequestException(
        `Only ${availableQuantity} units are available`,
      );
    }

    return this.prisma.cartItem.update({
      where: { id: itemId },
      data: { quantity: dto.quantity },
      include: {
        product: true,
      },
    });
  }

  async removeItem(userId: number, itemId: number) {
    const item = await this.prisma.cartItem.findFirst({
      where: {
        id: itemId,
        cart: { userId },
      },
    });

    if (!item) {
      throw new NotFoundException('Cart item not found');
    }

    await this.prisma.cartItem.delete({
      where: { id: itemId },
    });

    return { message: 'Item removed from cart successfully' };
  }

  async clearCart(userId: number) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
    });

    if (!cart) {
      throw new NotFoundException('Cart not found');
    }

    await this.prisma.cartItem.deleteMany({
      where: { cartId: cart.id },
    });

    return { message: 'Cart cleared successfully' };
  }
}
