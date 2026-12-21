import { isProduction, type EnvironmentSource } from './environment.js';

export type CorsConfiguration = {
  origin: (
    origin: string | undefined,
    callback: (error: Error | null, allow?: boolean) => void,
  ) => void;
  credentials: boolean;
  methods: string[];
  allowedHeaders: string[];
  maxAge: number;
};

const DEVELOPMENT_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
];

const ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'Idempotency-Key',
  'Accept',
];

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

export function allowedOrigins(source: EnvironmentSource): string[] {
  const configured = (source.FRONTEND_URL ?? '')
    .split(',')
    .map(normalizeOrigin)
    .filter((origin) => origin.length > 0);

  if (configured.length > 0) {
    return configured;
  }

  return isProduction(source) ? [] : DEVELOPMENT_ORIGINS;
}

export function buildCorsOptions(
  source: EnvironmentSource,
): CorsConfiguration {
  const origins = allowedOrigins(source);

  return {
    origin: (origin, callback) => {
      if (!origin || origins.includes(normalizeOrigin(origin))) {
        callback(null, true);

        return;
      }

      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ALLOWED_HEADERS,
    maxAge: 600,
  };
}
