import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  UseGuards,
  Req,
} from '@nestjs/common';
import { UsersService } from './users.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

@UseGuards(JwtAuthGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @UseGuards(PermissionsGuard)
  @Permissions('VIEW_USERS')
  @Get()
  async findAllUsers(
    @Req()
    req: {
      user: { userId: number; roleId: number; branchIds: number[] };
    },
  ) {
    return this.usersService.findAllUsers(
      req.user.userId,
      req.user.roleId,
      req.user.branchIds,
    );
  }

  @Get('me')
  async findMyprofile(@Req() req: { user: { userId: number } }) {
    return this.usersService.findMyProfile(req.user.userId);
  }

  @UseGuards(PermissionsGuard)
  @Permissions('VIEW_USER_DETAILS')
  @Get(':id')
  async findOneUser(
    @Param('id', ParseIntPipe) id: number,
    @Req()
    req: {
      user: { userId: number; roleId: number; branchIds: number[] };
    },
  ) {
    return this.usersService.findUserById(
      id,
      req.user.userId,
      req.user.roleId,
      req.user.branchIds,
    );
  }
}
