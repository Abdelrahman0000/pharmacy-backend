import { IsDateString, IsInt, IsNotEmpty, IsNumber, IsString, Matches, Min } from "class-validator";

export class CreatePurchaseItemDto  {
@IsNotEmpty()
@IsInt()
@Min(1, { message: 'Product ID must be a positive integer' })
productId: number;

@IsNotEmpty()
@IsInt()
@Min(1, { message: 'Quantity must be a positive integer' })
quantity: number;

@IsNotEmpty()
@IsNumber()
@Min(0.01, { message: 'Unit Cost must be greater than zero' })
unitCost: number;

@IsNotEmpty()
@IsString({ message: 'Batch Number must be a string' })
@Matches(/\S/, {
  message: 'Batch Number must contain at least one non-whitespace character',
})
batchNumber: string;

@IsNotEmpty()
@IsDateString()
expiryDate: string;

}