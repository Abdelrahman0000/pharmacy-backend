import { SalesModule } from '../src/sales/sales.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('SalesModule guards', {
  module: SalesModule,
  path: '/sales',
  permission: 'VIEW_SALES',
});
