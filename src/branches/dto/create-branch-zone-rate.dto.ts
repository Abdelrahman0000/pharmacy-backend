import { IsIn, IsInt, IsNumber, IsOptional, Min } from 'class-validator';

export class CreateBranchZoneRateDto {
  @IsInt()
  @Min(1)
  branchId: number;

  @IsInt()
  @Min(1)
  zoneId: number;

  @IsIn(['STANDARD', 'EXPRESS'])
  service: 'STANDARD' | 'EXPRESS';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  fee: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  minMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  maxMinutes?: number;
}
