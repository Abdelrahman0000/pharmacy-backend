import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsInt, IsOptional, Min } from 'class-validator';

export class CreateEmployeeDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  email: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  jobTitleId: number;

  @IsOptional()
  @IsBoolean()
  isOnDuty?: boolean;
}
