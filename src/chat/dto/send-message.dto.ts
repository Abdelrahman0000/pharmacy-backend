import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

export class SendMessageDto {
  @IsOptional()
  @IsString()
  @Matches(/\S/, {
    message: 'body must contain at least one non-whitespace character',
  })
  @MaxLength(2000)
  body?: string;

  @IsUUID()
  clientMessageId: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  attachmentIds?: number[];
}