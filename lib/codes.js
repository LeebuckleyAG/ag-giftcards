import { randomInt } from 'node:crypto';

// 31 characters, no 0/O/1/I/L look-alikes. 12 chars = ~59 bits.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateCode() {
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

// What staff and customers see: XXXX-XXXX-XXXX
export function display(code) {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

// Accepts any casing/spacing/hyphens. Returns the canonical 12-char form or null.
export function normalise(input) {
  if (typeof input !== 'string') return null;
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== 12) return null;
  for (const ch of s) if (!ALPHABET.includes(ch)) return null;
  return s;
}

// Expiry: end of the day (Europe/London) six months after issue, month-end clamped.
export function expiryParts(months, now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const [y, m, d] = fmt.format(now).split('-').map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, day: Math.min(d, lastDay) };
}
