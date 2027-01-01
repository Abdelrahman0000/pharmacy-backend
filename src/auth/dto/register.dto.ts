import { Transform } from 'class-transformer';
import { IsPhoneNumber } from 'class-validator';
import { normalizeEgyptianPhone } from '../../common/validation/normalize-egyptian-phone.js';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MinLength,
  MaxLength,
} from 'class-validator';

export class RegisterDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @Transform(({ value }) => normalizeEgyptianPhone(value))
  @IsString()
  @IsPhoneNumber('EG', { message: 'phone must be a valid Egyptian phone number' })
  phone: string;

  @IsString()
  @MinLength(8)
  password: string;
}
