import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  Min,
} from 'class-validator';

export class CreateDeliveryTripDto {
  @IsInt()
  @Min(1)
  branchId: number;

  @IsInt()
  @Min(1)
  driverId: number;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  orderIds: number[];
}
