// commercetools sync. UNTESTED against a live project: written from the public API docs.
// Disabled unless CT_ENABLED=1. Env: CT_AUTH_URL, CT_API_URL, CT_PROJECT_KEY, CT_CLIENT_ID,
// CT_CLIENT_SECRET, CT_CART_DISCOUNT_IDS ('{"1000":"<id>","1500":"<id>",...}' from `npm run ct-setup`).
import { display } from './codes.js';

export const enabled = () => process.env.CT_ENABLED === '1';

let token = null;
let tokenExp = 0;

async function accessToken() {
  if (token && Date.now() < tokenExp - 30_000) return token;
  const basic = Buffer.from(`${process.env.CT_CLIENT_ID}:${process.env.CT_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(`${process.env.CT_AUTH_URL}/oauth/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`CT auth ${res.status}`);
  const j = await res.json();
  token = j.access_token;
  tokenExp = Date.now() + j.expires_in * 1000;
  return token;
}

export async function ct(path, init = {}) {
  const res = await fetch(`${process.env.CT_API_URL}/${process.env.CT_PROJECT_KEY}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`CT ${res.status}: ${body?.message || text}`), { status: res.status, body });
  return body;
}

async function findCode(code) {
  const r = await ct(`/discount-codes?where=${encodeURIComponent(`code="${display(code)}"`)}&limit=1`);
  return r.results[0] || null;
}

// Create the one-use discount code for a card. Idempotent: reuses an existing code.
export async function createCode(card) {
  if (!enabled()) return { skipped: true };
  const existing = await findCode(card.code);
  if (existing) return { id: existing.id, reused: true };
  const ids = JSON.parse(process.env.CT_CART_DISCOUNT_IDS || '{}');
  const discountId = ids[String(card.value_pence)];
  if (!discountId) throw new Error(`No CT cart discount configured for ${card.value_pence}`);
  const created = await ct('/discount-codes', {
    method: 'POST',
    body: JSON.stringify({
      code: display(card.code),
      name: { 'en-GB': `Gift card £${card.value_pence / 100}` },
      cartDiscounts: [{ typeId: 'cart-discount', id: discountId }],
      isActive: card.status === 'active',
      maxApplications: 1,
      maxApplicationsPerCustomer: 1,
      validUntil: new Date(card.expires_at).toISOString(),
    }),
  });
  return { id: created.id };
}

// Make CT match the ledger: active in ledger => active in CT, otherwise deactivated.
export async function setActive(card, isActive) {
  if (!enabled()) return { skipped: true };
  const existing = await findCode(card.code);
  if (!existing) {
    if (isActive) return createCode(card);
    return { missing: true };
  }
  if (existing.isActive === isActive) return { id: existing.id, unchanged: true };
  await ct(`/discount-codes/${existing.id}`, {
    method: 'POST',
    body: JSON.stringify({ version: existing.version, actions: [{ action: 'changeIsActive', isActive }] }),
  });
  return { id: existing.id };
}

export async function fetchOrder(orderId) {
  return ct(`/orders/${orderId}?expand=discountCodes[*].discountCode`);
}
