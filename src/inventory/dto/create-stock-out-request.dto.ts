import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

export class CreateStockOutRequestDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  batchId: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity: number;
}
