# AG Gift Cards (Christmas 2026 stopgap)

Single-use, digital-only gift cards: £10/15/20/25/50, valid 6 months, unused value is forfeited.
One ledger, two ways to spend a card: in store (portal) and online (commercetools discount code).

## Deploy (Vercel)
1. New Vercel project from this folder. Add a Postgres (Neon via Vercel Marketplace).
2. Env vars: `DATABASE_URL`, `SESSION_SECRET` (32+ random chars), `WEBHOOK_SECRET` (random).
   Tables are created automatically on first request.
3. First admin: set `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME` and `BOOTSTRAP_ADMIN_PASSWORD` (a temporary password) before the first
   request. An admin is created if there are no users yet, and must change the password at first login. Delete those three vars afterwards.
   (Alternative: `DATABASE_URL=... node scripts/create-user.js you@x.com "Your Name" admin`.) Then add CS and store users from the Users tab.
4. Local preview with demo data: `npm i && npm run dev` (in-memory DB, http://localhost:3000). `npm test` runs the suite.

## Online redemption (commercetools) - NOT TESTED against a live project
1. Set `CT_ENABLED=1`, `CT_AUTH_URL`, `CT_API_URL`, `CT_PROJECT_KEY`, `CT_CLIENT_ID`, `CT_CLIENT_SECRET`
   (scopes: manage_discount_codes, manage_cart_discounts, view_orders).
2. `npm run ct-setup` once: creates 5 cart discounts (absolute amount off the cart total, only when basket >= card value,
   only via a code). Put the printed `CT_CART_DISCOUNT_IDS` in the env.
3. Each card issued also creates a one-use commercetools discount code with the same string. A store redemption or void
   deactivates it; an online order using it marks the card redeemed. If the same card turns up on a second order the
   Monitor tab raises a double-spend alert.
4. Gift card products: create SKUs matching `lib/config.js` (default AG-GC-10/15/20/25/50) or set `GC_SKU_MAP`.
   Point a commercetools subscription (order messages) at `POST /api/webhooks__order` (single path segment: Vercel does not route deeper API paths here) with header `x-webhook-secret`.
   It only issues once the order's paymentState is Paid. Until it is wired, CS issues cards by hand on the Issue tab.

## Not done
- Emarsys email: `lib/notify.js` only logs. CS can find codes by order number and send them on.
- No MFA or SSO (individual accounts + scrypt + lockout only).
- Till: staff take a redemption as a voucher/manual tender. Someone must confirm what the POS offers.
- Refunds on orders paid with a card: CS issues a replacement from the Issue tab.
