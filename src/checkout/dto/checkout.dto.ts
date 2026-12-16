import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MaxLength,
} from 'class-validator';

import { DeliveryType } from '../../generated/prisma/client.js';

export class CheckoutDto {
  @IsInt()
  @Min(1)
  addressId: number;

  @IsEnum(DeliveryType)
  service: DeliveryType;

  @IsString()
  @MaxLength(100)
  recipientName: string;

  @IsString()
  @MaxLength(20)
  recipientPhone: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  customerNotes?: string;
}
