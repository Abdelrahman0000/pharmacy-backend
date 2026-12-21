import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';

export class CreateCategoryDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'key must be a lowercase slug such as pain-relief',
  })
  key: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, {
    message: 'nameAr must contain at least one non-whitespace character',
  })
  nameAr: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, {
    message: 'nameEn must contain at least one non-whitespace character',
  })
  nameEn: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/, {
    message: 'description must contain at least one non-whitespace character',
  })
  description?: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/, {
    message: 'imageUrl must contain at least one non-whitespace character',
  })
  imageUrl?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
