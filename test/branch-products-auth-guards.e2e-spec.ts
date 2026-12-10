import { BranchProductsModule } from '../src/branch-products/branch-products.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('BranchProductsModule guards', {
  module: BranchProductsModule,
  path: '/branch-products/manage',
  permission: 'MANAGE_BRANCH_PRODUCTS',
});
