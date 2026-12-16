import { PartialType } from '@nestjs/mapped-types';
import { CreateUserAddressDto } from './create-user-address.dto.js';

export class UpdateUserAddressDto extends PartialType(CreateUserAddressDto) {}
