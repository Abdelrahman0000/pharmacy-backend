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
import { CreateSaleReturnItemDto } from './create-sale-return-item.dto.js';

export class CreateSaleReturnDto {
  @IsNotEmpty()
  @IsInt()
  @Min(1, { message: 'Sales ID must be a positive integer' })
  salesId: number;

  @IsNotEmpty()
  @IsString()
  @Matches(/\S/, {
    message: 'return Number must contain at least one non-whitespace character',
  })
  returnNumber: string;

  @IsNotEmpty()
  @IsArray()
  @ArrayMinSize(1, {
    message: 'Sale must contain at least one item',
  })
  @ValidateNested({ each: true })
  @Type(() => CreateSaleReturnItemDto)
  items: CreateSaleReturnItemDto[];
}
