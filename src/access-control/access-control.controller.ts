import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AccessControlService } from './access-control.service.js';

@Controller('access-control')
@UseGuards(JwtAuthGuard)
export class AccessControlController {
  constructor(private readonly service: AccessControlService) {}

  @Get('roles')
  getRoles(@Req() req: { user: { userId: number } }) {
    return this.service.getRoles(req.user.userId);
  }

  @Get('permissions')
  getPermissions(@Req() req: { user: { userId: number } }) {
    return this.service.getPermissions(req.user.userId);
  }

  @Put('roles/:id/permissions')
  updateRolePermissions(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { permissionIds?: number[] },
    @Req() req: { user: { userId: number } },
  ) {
    return this.service.updateRolePermissions(req.user.userId, id, body.permissionIds);
  }

  @Get('job-titles/active')
  getActiveJobTitlesForStaff(@Req() req: { user: { userId: number } }) {
    return this.service.getActiveJobTitlesForStaff(req.user.userId);
  }

  @Get('job-titles')
  getJobTitles(@Req() req: { user: { userId: number } }) {
    return this.service.getJobTitles(req.user.userId);
  }

  @Post('job-titles')
  createJobTitle(
    @Body() body: { name?: string; description?: string },
    @Req() req: { user: { userId: number } },
  ) {
    return this.service.createJobTitle(req.user.userId, body);
  }

  @Patch('job-titles/:id')
  updateJobTitle(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { name?: string; description?: string; isActive?: boolean },
    @Req() req: { user: { userId: number } },
  ) {
    return this.service.updateJobTitle(req.user.userId, id, body);
  }

  @Delete('job-titles/:id')
  deactivateJobTitle(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.service.deactivateJobTitle(req.user.userId, id);
  }

  @Get('role-history')
  getRoleHistory(
    @Query('userId') userId: string | undefined,
    @Req() req: { user: { userId: number } },
  ) {
    const parsedUserId = userId === undefined ? undefined : Number(userId);
    return this.service.getRoleHistory(req.user.userId, parsedUserId);
  }
}
