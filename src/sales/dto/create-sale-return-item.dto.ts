import { IsInt, IsNotEmpty, Min } from 'class-validator';

export class CreateSaleReturnItemDto {
  @IsNotEmpty()
  @IsInt()
  @Min(1, { message: 'Product ID must be a positive integer' })
  salesItemId: number;

  @IsNotEmpty()
  @IsInt()
  @Min(1, { message: 'Quantity must be a positive integer' })
  quantity: number;
}
