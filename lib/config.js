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
