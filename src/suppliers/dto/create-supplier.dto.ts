import { IsBoolean, IsEmail, IsNotEmpty, IsOptional, IsString, Matches } from "class-validator";

export class CreateSupplierDto {
        
@IsString()
@IsNotEmpty()
@Matches(/\S/, {
  message: 'name must contain at least one non-whitespace character',
})
name: string;
@IsOptional()
@IsEmail()
email?: string;

@IsNotEmpty()
@IsString()
@Matches(/\S/, {
  message: 'phone must contain at least one non-whitespace character',
})
phone: string;
@IsOptional()
@IsString()
@Matches(/\S/, {
  message: 'address must contain at least one non-whitespace character',
})
address?: string;
@IsOptional()
@IsBoolean()
isActive?: boolean=true;
}