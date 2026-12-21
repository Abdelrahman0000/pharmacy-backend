import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

const toList = ({ value }: { value: unknown }): unknown => {
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  return value;
};

export const PRODUCT_SORTS = [
  'newest',
  'price-asc',
  'price-desc',
  'name',
] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const AVAILABILITY_MODES = ['any', 'inBranch', 'anywhere'] as const;
export type AvailabilityMode = (typeof AVAILABILITY_MODES)[number];

export class FilterProductsDto {
  @IsOptional()
  @IsString()
  @Matches(/\S/, { message: 'q must not be blank' })
  q?: string;

  @IsOptional()
  @Transform(toList)
  @IsString({ each: true })
  category?: string[];

  @IsOptional()
  @Transform(toList)
  @IsString({ each: true })
  manufacturer?: string[];

  @IsOptional()
  @IsIn(['any', 'true', 'false'])
  prescription?: 'any' | 'true' | 'false';

  @IsOptional()
  @IsIn(AVAILABILITY_MODES)
  availability?: AvailabilityMode;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minPrice?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  maxPrice?: number;

  @IsOptional()
  @IsIn(PRODUCT_SORTS)
  sort?: ProductSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  limit?: number;
}
