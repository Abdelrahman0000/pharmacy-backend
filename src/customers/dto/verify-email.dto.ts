import { IsNotEmpty, IsString, Matches } from 'class-validator';

export class VerifyEmailDto {
  @IsNotEmpty()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, { message: 'Invalid token format' })
  token: string;
}
