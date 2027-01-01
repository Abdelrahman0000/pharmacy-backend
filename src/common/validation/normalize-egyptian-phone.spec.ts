import { describe, expect, it } from 'vitest';
import { normalizeEgyptianPhone } from './normalize-egyptian-phone.js';

describe('normalizeEgyptianPhone', () => {
  it('normalizes valid Egyptian local mobile numbers', () => {
    expect(normalizeEgyptianPhone('01000010001')).toBe('+201000010001');
  });

  it('normalizes Egyptian numbers with an international prefix', () => {
    expect(normalizeEgyptianPhone('00201000010001')).toBe('+201000010001');
  });

  it('normalizes Arabic numerals and separators', () => {
    expect(normalizeEgyptianPhone('٠١٠ ٠٠٠١ ٠٠٠١')).toBe('+201000010001');
  });

  it('preserves invalid input for the phone validator to reject', () => {
    expect(normalizeEgyptianPhone('0066568560')).toBe('0066568560');
  });

  it('does not transform non-string values', () => {
    expect(normalizeEgyptianPhone(null)).toBeNull();
  });
});
