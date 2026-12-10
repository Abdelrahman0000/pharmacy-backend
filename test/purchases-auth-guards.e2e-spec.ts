import { PurchasesModule } from '../src/purchases/purchases.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('PurchasesModule guards', {
  module: PurchasesModule,
  path: '/purchases',
  permission: 'VIEW_PURCHASES',
});
