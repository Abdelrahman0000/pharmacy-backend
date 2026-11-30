
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Min,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';
import { CreatePurchaseItemDto } from './create-purchase-item.dto.js';

export class CreatePurchaseDto {
  @IsNotEmpty()
  @IsInt()
  @Min(1, { message: 'Supplier ID must be a positive integer' })
  supplierId: number;

  @IsNotEmpty()
  @IsInt()
  @Min(1, { message: 'Branch ID must be a positive integer' })
  branchId: number;

  @IsNotEmpty()
  @IsString()
  @Matches(/\S/, {
    message: 'Invoice Number must contain at least one non-whitespace character',
  })
  invoiceNumber: string;

  @IsNotEmpty()
  @IsArray()
  @ArrayMinSize(1, {
    message: 'Purchase must contain at least one item',
  })
  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseItemDto)
  items: CreatePurchaseItemDto[];
}
