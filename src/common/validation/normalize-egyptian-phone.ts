export function normalizeEgyptianPhone(value: unknown): unknown {
  if (typeof value !== 'string') return value;

  const normalized = value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 1632))
    .trim()
    .replace(/[\s().-]/g, '');

  if (/^01[0125]\d{8}$/.test(normalized)) {
    return '+20' + normalized.slice(1);
  }

  if (/^201[0125]\d{8}$/.test(normalized)) {
    return '+' + normalized;
  }

  if (/^00201[0125]\d{8}$/.test(normalized)) {
    return '+' + normalized.slice(2);
  }

  return normalized;
}
