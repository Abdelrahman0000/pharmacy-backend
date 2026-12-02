import { Body, Controller, Post } from '@nestjs/common';
import { CustomersService } from './customers.service.js';
import { RegisterCustomerDto } from './dto/register-customer.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { LoginCustomerDto } from './dto/login-customer.dto.js';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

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
}
