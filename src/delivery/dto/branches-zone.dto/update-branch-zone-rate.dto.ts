import { IsBoolean, IsInt, IsNumber, IsOptional, Min } from 'class-validator';

export class UpdateBranchZoneRateDto {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  fee?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  minMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  maxMinutes?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
