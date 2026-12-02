import { Body, Controller, Post } from '@nestjs/common';
import { CustomersService } from './customers.service.js';
import { RegisterCustomerDto } from './dto/register-customer.dto.js';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post('register')
  async registerCustomer(@Body() data: RegisterCustomerDto) {
    return this.customersService.registerCustomer(data);
  }
}
