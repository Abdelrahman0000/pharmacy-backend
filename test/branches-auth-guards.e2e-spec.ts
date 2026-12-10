import { BranchesModule } from '../src/branches/branches.module.js';
import { describeAuthGuards } from './helpers/auth-guard-suite.js';

describeAuthGuards('BranchesModule guards', {
  module: BranchesModule,
  path: '/branches/inactive',
  permission: 'MANAGE_BRANCHES',
});
