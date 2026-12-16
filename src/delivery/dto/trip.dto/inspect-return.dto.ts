import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class InspectReturnItemDto {
  @IsInt()
  @Min(1)
  allocationId: number;

  @IsInt()
  @Min(0)
  damagedQuantity: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class InspectReturnDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InspectReturnItemDto)
  items: InspectReturnItemDto[];
}
