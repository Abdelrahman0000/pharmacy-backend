import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import { DeliveryService } from './delivery.service.js';
import { CreateDeliveryZoneDto } from './dto/delivery-zone.dto/create-delivery-zone.dto.js';
import { UpdateDeliveryZoneDto } from './dto/delivery-zone.dto/update-delivery-zone.dto.js';
import { FindDeliveryZonesDto } from './dto/delivery-zone.dto/find-delivery-zones.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CreateUserAddressDto } from './dto/user-address.dto/create-user-address.dto.js';
import { UpdateUserAddressDto } from './dto/user-address.dto/update-user-address.dto.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';
import { CreateBranchZoneRateDto } from './dto/branches-zone.dto/create-branch-zone-rate.dto.js';
import { FindBranchZoneRatesDto } from './dto/branches-zone.dto/find-branch-zone-rates.dto.js';
import { UpdateBranchZoneRateDto } from './dto/branches-zone.dto/update-branch-zone-rate.dto.js';
import { FindBranchRecommendationsDto } from './dto/branch-recommendation.dto/find-branch-recommendations.dto.js';
import { CreateDeliveryTripDto } from './dto/trip.dto/create-delivery-trip.dto.js';
import { FindEligibleDriversDto } from './dto/trip.dto/find-eligible-drivers.dto.js';
import { ConfirmDeliveryDto } from './dto/trip.dto/confirm-delivery.dto.js';
import { FailDeliveryDto } from './dto/trip.dto/fail-delivery.dto.js';
import { InspectReturnDto } from './dto/trip.dto/inspect-return.dto.js';

@Controller('delivery')
export class DeliveryController {
  constructor(private readonly deliveryService: DeliveryService) {}

  @Get('zones')
  findAllZones(@Query() query: FindDeliveryZonesDto) {
    return this.deliveryService.findAllZones(query);
  }

  @Get('zones/:id')
  findOneZone(@Param('id', ParseIntPipe) id: number) {
    return this.deliveryService.findOneZone(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Post('zones')
  createZone(@Body() dto: CreateDeliveryZoneDto) {
    return this.deliveryService.createZone(dto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Patch('zones/:id')
  updateZone(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateDeliveryZoneDto,
  ) {
    return this.deliveryService.updateZone(id, dto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Patch('zones/:id/deactivate')
  deactivateZone(@Param('id', ParseIntPipe) id: number) {
    return this.deliveryService.deactivateZone(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Patch('zones/:id/activate')
  activateZone(@Param('id', ParseIntPipe) id: number) {
    return this.deliveryService.activateZone(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('addresses')
  createAddress(
    @Body() dto: CreateUserAddressDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.createAddress(req.user.userId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('addresses')
  findMyAddresses(@Req() req: { user: { userId: number } }) {
    return this.deliveryService.findMyAddresses(req.user.userId);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('addresses/:id')
  updateAddress(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateUserAddressDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.updateAddress(req.user.userId, id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('addresses/:id')
  deleteAddress(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.deleteAddress(req.user.userId, id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Post('branch-zone-rates')
  createBranchZoneRate(@Body() dto: CreateBranchZoneRateDto) {
    return this.deliveryService.createBranchZoneRate(dto);
  }

  @Get('branch-zone-rates')
  findAllBranchZoneRates(@Query() dto: FindBranchZoneRatesDto) {
    return this.deliveryService.findAllBranchZoneRates(dto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Patch('branch-zone-rates/:id')
  updateBranchZoneRate(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBranchZoneRateDto,
  ) {
    return this.deliveryService.updateBranchZoneRate(id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('branches/recommendations')
  findBranchRecommendations(
    @Body() dto: FindBranchRecommendationsDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.findBranchRecommendations(req.user.userId, dto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_DELIVERY')
  @Get('drivers/eligible')
  findEligibleDrivers(
    @Query() dto: FindEligibleDriversDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.findEligibleDrivers(req.user.userId, dto.branchId);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_DELIVERY')
  @Get('trips')
  findTrips(
    @Query('branchId') branchId: string | undefined,
    @Req() req: { user: { userId: number } },
  ) {
    const parsedBranchId = branchId === undefined ? undefined : Number(branchId);
    if (parsedBranchId !== undefined && (!Number.isInteger(parsedBranchId) || parsedBranchId <= 0)) {
      throw new BadRequestException('branchId must be a positive integer');
    }
    return this.deliveryService.findTrips(req.user.userId, parsedBranchId);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_DELIVERY')
  @Get('trips/:id')
  findTrip(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.findTrip(req.user.userId, id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_DELIVERY')
  @Post('trips')
  createTrip(
    @Body() dto: CreateDeliveryTripDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.createTrip(req.user.userId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('trips/:id/start')
  startTrip(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.startTrip(req.user.userId, id);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('orders/:orderId/confirm')
  confirmDelivery(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: ConfirmDeliveryDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.confirmDelivery(req.user.userId, orderId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('orders/:orderId/fail')
  failDelivery(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: FailDeliveryDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.failDelivery(req.user.userId, orderId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('orders/:orderId/resend-otp')
  resendDeliveryOtp(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.resendDeliveryOtp(req.user.userId, orderId);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('trips/:id/return')
  returnTripToBranch(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.returnTripToBranch(req.user.userId, id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('PROCESS_DELIVERY_RETURNS')
  @Patch('orders/:orderId/receive-return')
  receiveReturn(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.receiveReturn(req.user.userId, orderId);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('PROCESS_DELIVERY_RETURNS')
  @Patch('orders/:orderId/inspect-return')
  inspectReturn(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: InspectReturnDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.inspectReturn(req.user.userId, orderId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('orders/:orderId/collect-cash')
  collectCash(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.collectCash(req.user.userId, orderId);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('trips/:id/complete')
  completeTrip(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.deliveryService.completeTrip(req.user.userId, id);
  }
}
