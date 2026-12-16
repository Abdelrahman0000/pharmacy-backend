import {
  ArrayMinSize,
  IsArray,
  IsInt,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { BranchRecommendationItemDto } from './branch-recommendation-item.dto.js';

export class FindBranchRecommendationsDto {
  @IsInt()
  @Min(1)
  addressId: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => BranchRecommendationItemDto)
  items: BranchRecommendationItemDto[];
}
