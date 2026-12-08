import { IsNotEmpty, IsString, MinLength, Matches } from 'class-validator';

export class ResetPasswordDto {
  @IsNotEmpty()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, { message: 'Invalid token format' })
  token: string;

  @IsString()
  @MinLength(8)
  password: string;
}
