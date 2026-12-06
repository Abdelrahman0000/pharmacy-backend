import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { PurchaseStatus, SalesStatus } from '../../generated/prisma/enums.js';

export class GetSaleDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customerId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number;

  @IsOptional()
  @IsEnum(SalesStatus)
  status?: SalesStatus;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, {
    message:
      'Invoice Number must contain at least one non-whitespace character',
  })
  invoiceNumber?: string;

  @IsOptional()
  @IsISO8601()
  startDate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 10;
}
