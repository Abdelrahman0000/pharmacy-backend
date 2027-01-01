import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './config/environment.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ProductsModule } from './products/products.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { BranchesModule } from './branches/branches.module.js';
import { BranchProductsModule } from './branch-products/branch-products.module.js';
import { BatchesModule } from './batches/batches.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { SuppliersModule } from './suppliers/suppliers.module.js';
import { PurchasesModule } from './purchases/purchases.module.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { EmailModule } from './email/email.module.js';
import { SalesModule } from './sales/sales.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { CartModule } from './cart/cart.module.js';
import { CheckoutModule } from './checkout/checkout.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { StaffModule } from './staff/staff.module.js';
import { ChatModule } from './chat/chat.module.js';
import { AccessControlModule } from './access-control/access-control.module.js';
import { ReportsModule } from './reports/reports.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnvironment,
    }),
    PrismaModule,
    ProductsModule,
    CategoriesModule,
    BranchesModule,
    BranchProductsModule,
    BatchesModule,
    InventoryModule,
    SuppliersModule,
    PurchasesModule,
    AuthModule,
    UsersModule,
    EmailModule,
    SalesModule,
    DeliveryModule,
    CartModule,
    CheckoutModule,
    OrdersModule,
    NotificationsModule,
    StaffModule,
    ChatModule,
    AccessControlModule,
    ReportsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
