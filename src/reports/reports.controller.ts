import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('dashboard')
  @Permissions('VIEW_SALES')
  dashboard(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('branchId') branchId: string | undefined,
    @Req() req: { user: { userId: number } },
  ) {
    const parsedBranchId = branchId === undefined ? undefined : Number(branchId);
    return this.reportsService.dashboard(req.user.userId, { from, to, branchId: parsedBranchId });
  }

  @Get('summary')
  @Permissions('VIEW_SALES')
  summary(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('branchId') branchId: string | undefined,
    @Req() req: { user: { userId: number } },
  ) {
    const parsedBranchId = branchId === undefined ? undefined : Number(branchId);
    return this.reportsService.summary(req.user.userId, { from, to, branchId: parsedBranchId });
  }
}
