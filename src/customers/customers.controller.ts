import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { CustomersService } from './customers.service.js';
import { RegisterCustomerDto } from './dto/register-customer.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { LoginCustomerDto } from './dto/login-customer.dto.js';
import { ForgotPasswordEmailDto } from './dto/forgot-password-email.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}
  @Get()
  async findAllCustomer() {
    return this.customersService.findAllUser();
  }
  @Get(':id')
  async findOneCustomer(@Param('id', ParseIntPipe) id: number) {
    return this.customersService.findCustomerById(id);
  }
  @Post('register')
  async registerCustomer(@Body() data: RegisterCustomerDto) {
    return this.customersService.registerCustomer(data);
  }
  @Post('verify-email')
  async verifyEmail(@Body() token: VerifyEmailDto) {
    return this.customersService.verifyEmail(token);
  }
  @Post('login')
  async loginCustomer(@Body() data: LoginCustomerDto) {
    return this.customersService.loginCustomer(data);
  }
  @Post('forgot-password')
  async forgotPassword(@Body() data: ForgotPasswordEmailDto) {
    return this.customersService.forgotPassword(data);
  }
  @Post('reset-password')
  async resetPassword(@Body() data: ResetPasswordDto) {
    return this.customersService.resetPassword(data);
  }
}
