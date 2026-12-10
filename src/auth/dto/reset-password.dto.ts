import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ResetPasswordDto {
  @IsNotEmpty()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, { message: 'Invalid token format' })
  token: string;

  @IsString()
  @MinLength(8)
  @MaxLength(64)
  password: string;
}
