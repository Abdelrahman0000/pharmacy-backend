import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export class MarkAsReadDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  upToSeq?: number;
}
