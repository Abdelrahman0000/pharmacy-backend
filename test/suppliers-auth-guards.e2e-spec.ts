import { SuppliersModule } from '../src/suppliers/suppliers.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('SuppliersModule guards', {
  module: SuppliersModule,
  path: '/suppliers',
  permission: 'VIEW_SUPPLIERS',
});
