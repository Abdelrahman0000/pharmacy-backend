import { BatchesModule } from '../src/batches/batches.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('BatchesModule guards', {
  module: BatchesModule,
  path: '/batches',
  permission: 'VIEW_BATCHES',
});
