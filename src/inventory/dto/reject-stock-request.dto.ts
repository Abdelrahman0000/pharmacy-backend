import {
  IsNotEmpty,
  IsString,
  Matches,
} from 'class-validator';

export class RejectStockRequestDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  reason: string;
}
