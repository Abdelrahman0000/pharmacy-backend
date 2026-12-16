import { IsIn, IsOptional, IsString } from 'class-validator';

export class FindDeliveryZonesDto {
  @IsOptional()
  @IsString()
  governorate?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  isActive?: string;
}
