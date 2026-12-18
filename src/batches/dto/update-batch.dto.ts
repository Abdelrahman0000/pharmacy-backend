import { IsString, Matches, IsDateString, IsOptional } from "class-validator";

export class UpdateBatchDto {
    

@IsOptional()
@IsString()
@Matches(/\S/,{
    message: 'batchNumber must contain at least one non-whitespace character',
})
  batchNumber :string
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'expiryDate must be a calendar date in YYYY-MM-DD format',
  })
    expiryDate : string


}