import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class SendMessageDto {
  @IsString()
  @Matches(/\S/, {
    message: 'body must contain at least one non-whitespace character',
  })
  @MaxLength(2000)
  body: string;

  @IsUUID()
  clientMessageId: string;
}
