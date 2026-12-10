import { ProductsModule } from '../src/products/products.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('ProductsModule guards', {
  module: ProductsModule,
  path: '/products/all',
  permission: 'VIEW_ALL_PRODUCTS',
});
