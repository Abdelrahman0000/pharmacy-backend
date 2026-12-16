import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { Resend } from 'resend';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class EmailService {
  private readonly resend: Resend;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');

    if (!apiKey) {
      throw new Error('RESEND_API_KEY is not configured');
    }

    this.resend = new Resend(apiKey);
  }

  async sendVerificationEmail(email: string, token: string) {
    const frontendUrl = this.configService.get<string>('FRONTEND_URL');

    if (!frontendUrl) {
      throw new Error('FRONTEND_URL is not configured');
    }

    const verificationUrl = `${frontendUrl}/verify-email?token=${encodeURIComponent(token)}`;

    const { error } = await this.resend.emails.send({
      from: 'Pharmacy <onboarding@resend.dev>',
      to: email,
      subject: 'Verify your email address',
      html: `
        <div style="margin: 0; padding: 40px 15px; background-color: #f3f6f4; font-family: Arial, sans-serif;">
          <div style="max-width: 520px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e5ebe7;">

            <div style="background-color: #16865b; padding: 28px 20px; text-align: center;">
              <h1 style="margin: 0; color: #ffffff; font-size: 26px;">
                Pharmacy
              </h1>
              <p style="margin: 8px 0 0; color: #e5f5ed; font-size: 14px;">
                Your Health, Our Priority
              </p>
            </div>

            <div style="padding: 35px 30px; text-align: center;">
              <div style="font-size: 42px; margin-bottom: 15px;">
                ✉️
              </div>

              <h2 style="margin: 0 0 15px; color: #1f2937; font-size: 23px;">
                Verify Your Email
              </h2>

              <p style="margin: 0 0 25px; color: #64748b; font-size: 15px; line-height: 1.7;">
                Welcome to Pharmacy! We're happy to have you with us.
                Please confirm your email address to activate your account.
              </p>

              <a
                href="${verificationUrl}"
                style="display: inline-block; padding: 14px 32px; background-color: #16865b; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: bold; border-radius: 7px;"
              >
                Verify My Email
              </a>

              <p style="margin: 28px 0 8px; color: #64748b; font-size: 13px;">
                This verification link will expire in <strong>30 minutes</strong>.
              </p>

              <p style="margin: 0; color: #94a3b8; font-size: 12px; line-height: 1.6;">
                If you didn't create an account, you can safely ignore this email.
              </p>
            </div>

            <div style="padding: 18px; background-color: #f8faf9; text-align: center; border-top: 1px solid #edf1ee;">
              <p style="margin: 0; color: #94a3b8; font-size: 12px;">
                © ${new Date().getFullYear()} Pharmacy. All rights reserved.
              </p>
            </div>

          </div>
        </div>
      `,
    });

    if (error) {
      throw new InternalServerErrorException(
        `Failed to send verification email: ${error.message}`,
      );
    }
  }

  async sendDeliveryOtpEmail(email: string, otp: string, orderNumber: string) {
    const { error } = await this.resend.emails.send({
      from: 'Pharmacy <onboarding@resend.dev>',
      to: email,
      subject: `Delivery confirmation - ${orderNumber}`,
      html: `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: auto; padding: 30px;">
        <h2>Confirm Your Delivery</h2>
        <p>Your order <strong>${orderNumber}</strong> is out for delivery.</p>
        <p>Share this code with the delivery driver only when you receive your order.</p>
        <h1 style="letter-spacing: 8px; text-align: center;">${otp}</h1>
      
        <p>If you have not received your order, do not share this code.</p>
      </div>
    `,
    });

    if (error) {
      throw new InternalServerErrorException(
        `Failed to send delivery OTP: ${error.message}`,
      );
    }
  }
}
