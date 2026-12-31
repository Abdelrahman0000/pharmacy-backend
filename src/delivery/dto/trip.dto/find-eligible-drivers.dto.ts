import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

export class FindEligibleDriversDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId: number;
}
