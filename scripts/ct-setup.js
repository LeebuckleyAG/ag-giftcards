// Creates one cart discount per denomination in commercetools (UNTESTED against a live project).
// Each: absolute amount off the cart total, only when the basket total >= card value, only via a discount code.
// Prints CT_CART_DISCOUNT_IDS to put in the environment. Run once, with CT_* env vars set.
import { ct } from '../lib/commercetools.js';
import { denominations } from '../lib/config.js';

const ids = {};
for (const p of denominations()) {
  const gbp = (p / 100).toFixed(2);
  const d = await ct('/cart-discounts', {
    method: 'POST',
    body: JSON.stringify({
      name: { 'en-GB': `Gift card £${p / 100}` },
      key: `gift-card-${p}`,
      value: { type: 'absolute', money: [{ currencyCode: 'GBP', centAmount: p }] },
      target: { type: 'totalPrice' },
      cartPredicate: `totalPrice >= "${gbp} GBP"`,
      sortOrder: `0.9${String(p).padStart(5, '0')}`,
      requiresDiscountCode: true,
      isActive: true,
      stackingMode: 'StopAfterThisDiscount',
    }),
  });
  ids[p] = d.id;
  console.log(`£${p / 100}: ${d.id}`);
}
console.log('\nCT_CART_DISCOUNT_IDS=' + JSON.stringify(ids));
