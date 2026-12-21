export type AuthRateLimitRule = {
  bucket: string;
  limit: number;
  windowSeconds: number;
};

export const AUTH_RATE_LIMITS = {
  loginByIp: { bucket: 'auth:login:ip', limit: 30, windowSeconds: 900 },
  loginByAccount: {
    bucket: 'auth:login:account',
    limit: 10,
    windowSeconds: 900,
  },
  registerByIp: { bucket: 'auth:register:ip', limit: 10, windowSeconds: 3600 },
  forgotPasswordByIp: {
    bucket: 'auth:forgot-password:ip',
    limit: 10,
    windowSeconds: 900,
  },
  forgotPasswordByAccount: {
    bucket: 'auth:forgot-password:account',
    limit: 5,
    windowSeconds: 900,
  },
  resetPasswordByIp: {
    bucket: 'auth:reset-password:ip',
    limit: 20,
    windowSeconds: 900,
  },
  resetPasswordByToken: {
    bucket: 'auth:reset-password:token',
    limit: 10,
    windowSeconds: 900,
  },
  verifyEmailByIp: {
    bucket: 'auth:verify-email:ip',
    limit: 30,
    windowSeconds: 900,
  },
  verifyEmailByToken: {
    bucket: 'auth:verify-email:token',
    limit: 20,
    windowSeconds: 900,
  },
} as const satisfies Record<string, AuthRateLimitRule>;
