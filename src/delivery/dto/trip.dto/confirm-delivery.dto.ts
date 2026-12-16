import { IsString, Matches } from 'class-validator';

export class ConfirmDeliveryDto {
  @IsString()
  @Matches(/^\d{6}$/)
  otp: string;
}
