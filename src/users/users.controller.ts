import { Controller, Get, Param, ParseIntPipe } from '@nestjs/common';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}
  @Get()
  async findAllUsers() {
    return this.usersService.findAllUsers();
  }
  @Get(':id')
  async findOneUser(@Param('id', ParseIntPipe) id: number) {
    return this.usersService.findUserById(id);
  }
}
