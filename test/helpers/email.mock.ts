/**
 * EmailService replacement for the e2e suite.
 *
 * Delivery OTPs are captured in a Map keyed by order number, so a test can read
 * the code the customer would have received. A test can also make the mailer
 * fail for one order (`failFor`), for a matching predicate (`failWhen`) or for
 * everything (`failAll`).
 */
export type SentOtp = { email: string; otp: string; orderNumber: string };

export const emailMock = {
  /** orderNumber -> OTP, the code the customer would have received. */
  otps: new Map<string, string>(),
  /** Every OTP e-mail that actually went out, oldest first. */
  sent: [] as SentOtp[],
  verification: [] as { email: string; token: string }[],
  reset: [] as { email: string; token: string }[],
  /** Order numbers whose e-mail must fail. */
  failFor: new Set<string>(),
  /** Optional predicate, receives the recipient and the order number. */
  failWhen: null as null | ((email: string, orderNumber: string) => boolean),
  failAll: false,

  async sendDeliveryOtpEmail(email: string, otp: string, orderNumber: string) {
    if (
      emailMock.failAll ||
      emailMock.failFor.has(orderNumber) ||
      emailMock.failWhen?.(email, orderNumber)
    ) {
      throw new Error('Resend is down');
    }

    emailMock.otps.set(orderNumber, otp);
    emailMock.sent.push({ email, otp, orderNumber });
  },

  async sendVerificationEmail(email: string, token: string) {
    emailMock.verification.push({ email, token });
  },

  async sendPasswordResetEmail(email: string, token: string) {
    emailMock.reset.push({ email, token });
  },

  /** The OTP the customer received for an order number, if it went out. */
  otpFor(orderNumber: string): string | undefined {
    return emailMock.otps.get(orderNumber);
  },

  clear() {
    emailMock.otps.clear();
    emailMock.sent = [];
    emailMock.verification = [];
    emailMock.reset = [];
    emailMock.failFor.clear();
    emailMock.failWhen = null;
    emailMock.failAll = false;
  },
};
