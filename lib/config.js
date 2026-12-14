// Denominations in pence. SKU names are a guess: override with GC_SKU_MAP='{"YOUR-SKU-10":1000,...}'
const DEFAULT_SKU_MAP = {
  'AG-GC-10': 1000,
  'AG-GC-15': 1500,
  'AG-GC-20': 2000,
  'AG-GC-25': 2500,
  'AG-GC-50': 5000,
};

export function skuMap() {
  if (process.env.GC_SKU_MAP) return JSON.parse(process.env.GC_SKU_MAP);
  return DEFAULT_SKU_MAP;
}

export function denominations() {
  return [...new Set(Object.values(skuMap()))].sort((a, b) => a - b);
}

export const EXPIRY_MONTHS = 6;
export const UNDO_WINDOW_MINUTES = 10;
export const SESSION_HOURS = 8;
export const MAX_ISSUE_BATCH = 20;
export const LOOKUP_MISS_LIMIT = 10; // misses per user per 10 minutes before lookups are blocked

export function pounds(pence) {
  return '£' + (pence / 100).toFixed(2);
}

// ---- TEST MODE -------------------------------------------------------------------------
// While the app is unconfigured (no SESSION_SECRET, no WEBHOOK_SECRET, commercetools sync off),
// a 4-digit PIN signs you in as a shared "Test user" (admin). That is a weak gate meant for
// testing with throwaway cards only. Setting SESSION_SECRET (or WEBHOOK_SECRET / CT_ENABLED=1)
// switches it off and real logins take over. TEST_MODE=0 also switches it off.
export const TEST_PIN = '1738';
export const testModeActive = () =>
  process.env.TEST_MODE !== '0' && !process.env.SESSION_SECRET && !process.env.WEBHOOK_SECRET && process.env.CT_ENABLED !== '1';
