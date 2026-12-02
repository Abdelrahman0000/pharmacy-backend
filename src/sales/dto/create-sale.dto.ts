import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Min,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';
import { CreateSaleItemDto } from './create-sale-item.dto.js';

export class CreateSaleDto {
  @IsOptional()
  @IsInt()
  @Min(1, { message: 'Customer ID must be a positive integer' })
  customerId?: number;

  @IsNotEmpty()
  @IsInt()
  @Min(1, { message: 'Branch ID must be a positive integer' })
  branchId: number;

  @IsNotEmpty()
  @IsString()
  @Matches(/\S/, {
    message:
      'Invoice Number must contain at least one non-whitespace character',
  })
  invoiceNumber: string;

  @IsNotEmpty()
  @IsArray()
  @ArrayMinSize(1, {
    message: 'Sale must contain at least one item',
  })
  @ValidateNested({ each: true })
  @Type(() => CreateSaleItemDto)
  items: CreateSaleItemDto[];
}
