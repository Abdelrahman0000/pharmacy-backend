import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type MailSender = { email: string; name?: string };

type MailContent = {
  preheader: string;
  iconSvg: string;
  title: string;
  lead: string;
  buttonLabel: string;
  buttonUrl: string;
  expiry: string;
  footnote: string;
};

function parseSender(value: string): MailSender {
  const match = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(value);

  if (match) {
    const name = match[1].replace(/^"|"$/g, '').trim();
    const email = match[2].trim();

    return name.length > 0 ? { email, name } : { email };
  }

  return { email: value.trim() };
}

function renderLayout(content: MailContent): string {
  return `
    <div dir="rtl" style="margin: 0; padding: 36px 14px; background-color: #f1f7ff; font-family: Tahoma, Arial, sans-serif; text-align: right;">
      <div style="max-width: 540px; margin: 0 auto; background-color: #ffffff; border-radius: 18px; overflow: hidden; border: 1px solid #e7edf3;">
        <div style="background-color: #102a56; padding: 26px 24px; text-align: center;">
          <div style="color: #ffffff; font-size: 24px; font-weight: bold; letter-spacing: 1px;">PHARMORA</div>
          <div style="color: #8ff0d6; font-size: 13px; margin-top: 6px;">صيدليتك المفضلة في متناول يدك</div>
        </div>
        <div style="height: 4px; background-color: #08a878;"></div>
        <div style="padding: 32px 26px; text-align: center;">
          <div style="line-height: 0;">${content.iconSvg}</div>
          <h1 style="margin: 16px 0 12px; color: #102a56; font-size: 22px; line-height: 1.5;">${content.title}</h1>
          <p style="margin: 0 0 24px; color: #4a5b72; font-size: 15px; line-height: 1.9;">${content.lead}</p>
          <a href="${content.buttonUrl}" style="display: inline-block; padding: 14px 34px; background-color: #08a878; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: bold; border-radius: 10px;">${content.buttonLabel}</a>
          <p style="margin: 24px 0 6px; color: #4a5b72; font-size: 13px; line-height: 1.8;">${content.expiry}</p>
          <p style="margin: 0; color: #8494a8; font-size: 12px; line-height: 1.8;">${content.footnote}</p>
        </div>
        <div style="padding: 18px; background-color: #f7faff; border-top: 1px solid #e7edf3; text-align: center;">
          <p style="margin: 0; color: #8494a8; font-size: 12px;">© ${new Date().getFullYear()} Pharmora — جميع الحقوق محفوظة.</p>
          <p style="margin: 6px 0 0; color: #8494a8; font-size: 11px;">الأسعار والتوافر يُعرضان بحسب الفرع المحدد.</p>
        </div>
      </div>
    </div>
  `;
}

@Injectable()
export class EmailService {
  private readonly apiKey: string;
  private readonly sender: MailSender;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('BREVO_API_KEY');
    const from = this.configService.get<string>('MAIL_FROM');

    if (!apiKey) {
      throw new Error('BREVO_API_KEY is not configured');
    }

    if (!from) {
      throw new Error('MAIL_FROM is not configured');
    }

    this.apiKey = apiKey;
    this.sender = parseSender(from);
  }

  private frontendUrl(): string {
    const frontendUrl = this.configService.get<string>('FRONTEND_URL');

    if (!frontendUrl) {
      throw new Error('FRONTEND_URL is not configured');
    }

    return frontendUrl;
  }

  private async deliver(
    to: string,
    subject: string,
    html: string,
    failureLabel: string,
  ) {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': this.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sender: this.sender,
        to: [{ email: to }],
        subject,
        htmlContent: html,
      }),
    });

    if (!response.ok) {
      const detail = await response.text();

      throw new InternalServerErrorException(
        `${failureLabel}: ${detail || response.statusText}`,
      );
    }
  }

  async sendVerificationEmail(email: string, token: string) {
    const verificationUrl = `${this.frontendUrl()}/verify-email?token=${encodeURIComponent(token)}`;

    await this.deliver(
      email,
      'تأكيد بريدك الإلكتروني — Pharmora',
      renderLayout({
        preheader: 'أكد بريدك الإلكتروني لتفعيل حسابك في Pharmora',
        iconSvg:
          '<svg width="46" height="46" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" role="presentation"><rect x="4" y="11" width="40" height="27" rx="6" fill="#eef5ff" stroke="#102a56" stroke-width="2.5"/><path d="M7 15l17 12 17-12" fill="none" stroke="#08a878" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        title: 'أكد بريدك الإلكتروني',
        lead: 'أهلًا بيك في Pharmora. اضغط الزرار اللي تحت عشان تفعّل حسابك وتقدر تطلب وتتابع طلباتك.',
        buttonLabel: 'تأكيد البريد',
        buttonUrl: verificationUrl,
        expiry: 'الرابط صالح لمدة <strong>30 دقيقة</strong> من وقت الإرسال.',
        footnote: 'لو ما طلبتش إنشاء حساب، تجاهل الرسالة دي.',
      }),
      'Failed to send verification email',
    );
  }

  async sendPasswordResetEmail(email: string, token: string) {
    const resetUrl = `${this.frontendUrl()}/reset-password?token=${encodeURIComponent(token)}`;

    await this.deliver(
      email,
      'إعادة تعيين كلمة المرور — Pharmora',
      renderLayout({
        preheader: 'رابط إعادة تعيين كلمة المرور لحسابك في Pharmora',
        iconSvg:
          '<svg width="46" height="46" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" role="presentation"><rect x="10" y="21" width="28" height="20" rx="5" fill="#eef5ff" stroke="#102a56" stroke-width="2.5"/><path d="M16.5 21v-6.5a7.5 7.5 0 0 1 15 0V21" fill="none" stroke="#08a878" stroke-width="3" stroke-linecap="round"/><circle cx="24" cy="31" r="3.2" fill="#102a56"/></svg>',
        title: 'إعادة تعيين كلمة المرور',
        lead: 'وصلنا طلب لإعادة تعيين كلمة المرور لحسابك في Pharmora. اضغط الزرار اللي تحت واختار كلمة مرور جديدة.',
        buttonLabel: 'تعيين كلمة مرور جديدة',
        buttonUrl: resetUrl,
        expiry:
          'الرابط صالح لمدة <strong>30 دقيقة</strong>، وبيشتغل مرة واحدة.',
        footnote:
          'لو ما طلبتش تغيير كلمة المرور، تجاهل الرسالة دي وكلمة المرور القديمة هتفضل شغالة.',
      }),
      'Failed to send password reset email',
    );
  }

  async sendDeliveryOtpEmail(email: string, otp: string, orderNumber: string) {
    const html = `
      <div dir="rtl" style="margin: 0; padding: 36px 14px; background-color: #f1f7ff; font-family: Tahoma, Arial, sans-serif; text-align: right;">
        <div style="max-width: 540px; margin: 0 auto; background-color: #ffffff; border-radius: 18px; overflow: hidden; border: 1px solid #e7edf3;">
          <div style="background-color: #102a56; padding: 26px 24px; text-align: center;">
            <div style="color: #ffffff; font-size: 24px; font-weight: bold; letter-spacing: 1px;">PHARMORA</div>
            <div style="color: #8ff0d6; font-size: 13px; margin-top: 6px;">صيدليتك المفضلة في متناول يدك</div>
          </div>
          <div style="height: 4px; background-color: #08a878;"></div>
          <div style="padding: 32px 26px; text-align: center;">
            <div style="line-height: 0;"><svg width="46" height="46" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" role="presentation"><rect x="3" y="15" width="25" height="17" rx="3" fill="#eef5ff" stroke="#102a56" stroke-width="2.5"/><path d="M28 21h7.5l6.5 6.5V32H28z" fill="#eef5ff" stroke="#102a56" stroke-width="2.5" stroke-linejoin="round"/><circle cx="13.5" cy="35.5" r="4" fill="#08a878"/><circle cx="34" cy="35.5" r="4" fill="#08a878"/></svg></div>
            <h1 style="margin: 16px 0 12px; color: #102a56; font-size: 22px;">تأكيد استلام الطلب</h1>
            <p style="margin: 0 0 18px; color: #4a5b72; font-size: 15px; line-height: 1.9;">طلبك <strong>${orderNumber}</strong> خرج للتوصيل. ادّي الكود ده للمندوب وقت الاستلام بس.</p>
            <div style="display: inline-block; padding: 14px 28px; background-color: #ddf7f1; color: #102a56; font-size: 26px; font-weight: bold; letter-spacing: 8px; border-radius: 10px;">${otp}</div>
            <p style="margin: 22px 0 0; color: #8494a8; font-size: 12px; line-height: 1.8;">لو ما استلمتش الطلب، متشاركش الكود مع أي حد.</p>
          </div>
          <div style="padding: 18px; background-color: #f7faff; border-top: 1px solid #e7edf3; text-align: center;">
            <p style="margin: 0; color: #8494a8; font-size: 12px;">© ${new Date().getFullYear()} Pharmora — جميع الحقوق محفوظة.</p>
          </div>
        </div>
      </div>
    `;

    await this.deliver(
      email,
      `تأكيد استلام الطلب ${orderNumber} — Pharmora`,
      html,
      'Failed to send delivery OTP',
    );
  }
}
