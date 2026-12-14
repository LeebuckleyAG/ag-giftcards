import { db } from './db.js';
import { generateCode, normalise, expiryParts, display } from './codes.js';
import { EXPIRY_MONTHS, UNDO_WINDOW_MINUTES, LOOKUP_MISS_LIMIT, skuMap, denominations } from './config.js';
import * as ct from './commercetools.js';
import { testModeActive } from './config.js';

export async function logEvent(cardId, type, user, detail = {}) {
  const d = await db();
  await d.query(
    'insert into events(card_id, type, user_id, store, detail) values ($1,$2,$3,$4,$5)',
    [cardId, type, user?.id ?? null, user?.store ?? null, JSON.stringify(detail)],
  );
}

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function cardState(c) {
  if (c.status === 'redeemed') return 'redeemed';
  if (c.status === 'void') return 'void';
  return new Date(c.expires_at) <= new Date() ? 'expired' : 'active';
}

// Which fields each role may see.
export function present(c, role) {
  const base = {
    code: display(c.code),
    state: cardState(c),
    value_pence: c.value_pence,
    expires_at: c.expires_at,
    redeemed_at: c.redeemed_at,
    redeemed_channel: c.redeemed_channel,
  };
  if (role === 'store') return base;
  return {
    ...base,
    id: c.id,
    sku: c.sku,
    issued_at: c.issued_at,
    order_ref: c.order_ref,
    recipient_email: c.recipient_email,
    note: c.note,
    redeemed_store: c.redeemed_store,
    redeemed_ref: c.redeemed_ref,
    redeemed_by_name: c.redeemed_by_name ?? null,
    void_reason: c.void_reason,
    ct_synced: c.ct_synced,
  };
}

const SELECT_CARD = `select c.*, u.name as redeemed_by_name from cards c left join users u on u.id = c.redeemed_by`;

export async function getByCode(raw) {
  const code = normalise(raw);
  if (!code) return null;
  const d = await db();
  const r = await d.query(`${SELECT_CARD} where c.code = $1`, [code]);
  return r.rows[0] || null;
}

async function checkLookupThrottle(user) {
  const d = await db();
  const r = await d.query(
    `select count(*)::int as n from events where type='lookup_miss' and user_id=$1 and at > now() - interval '10 minutes'`,
    [user.id],
  );
  if (r.rows[0].n >= LOOKUP_MISS_LIMIT) {
    throw new HttpError(429, 'Too many unrecognised codes. Wait 10 minutes or ask customer services.');
  }
}

export async function lookup(user, raw) {
  await checkLookupThrottle(user);
  const card = await getByCode(raw);
  if (!card) {
    await logEvent(null, 'lookup_miss', user, { tail: String(raw || '').slice(-4) });
    throw new HttpError(404, 'Code not recognised');
  }
  return present(card, user.role);
}

export async function redeem(user, { code, basket_pence, confirm_loss, ref }) {
  const card = await getByCode(code);
  if (!card) {
    await checkLookupThrottle(user);
    await logEvent(null, 'lookup_miss', user, { tail: String(code || '').slice(-4) });
    throw new HttpError(404, 'Code not recognised');
  }
  const state = cardState(card);
  if (state !== 'active') {
    await logEvent(card.id, 'redeem_rejected', user, { state });
    throw new HttpError(409, `Card is ${state}`, { card: present(card, user.role) });
  }
  if (Number.isInteger(basket_pence) && basket_pence < card.value_pence && !confirm_loss) {
    throw new HttpError(409, 'Basket is less than the card value', {
      needs_confirm: true,
      loss_pence: card.value_pence - basket_pence,
      card: present(card, user.role),
    });
  }
  const d = await db();
  const upd = await d.query(
    `update cards set status='redeemed', redeemed_at=now(), redeemed_by=$2, redeemed_store=$3,
       redeemed_channel='store', redeemed_ref=$4
     where id=$1 and status='active' and expires_at > now() returning id`,
    [card.id, user.id, user.store, ref || null],
  );
  if (upd.rows.length === 0) {
    // Lost a race with another till/online order.
    await logEvent(card.id, 'redeem_rejected', user, { state: 'race' });
    throw new HttpError(409, 'Card was just redeemed elsewhere');
  }
  const loss = Number.isInteger(basket_pence) && basket_pence < card.value_pence ? card.value_pence - basket_pence : 0;
  await logEvent(card.id, 'redeem', user, { channel: 'store', ref: ref || null, basket_pence: basket_pence ?? null, forfeited_pence: loss });
  const warnings = await syncCt(card, false, user);
  const fresh = await getByCode(code);
  return { card: present(fresh, user.role), warnings };
}

export async function undo(user, { code }) {
  const card = await getByCode(code);
  if (!card) throw new HttpError(404, 'Code not recognised');
  if (card.status !== 'redeemed') throw new HttpError(409, 'Card is not redeemed');
  const privileged = user.role === 'cs' || user.role === 'admin';
  if (!privileged) {
    const mine = card.redeemed_by === user.id && card.redeemed_channel === 'store';
    const ageMin = (Date.now() - new Date(card.redeemed_at).getTime()) / 60000;
    if (!mine || ageMin > UNDO_WINDOW_MINUTES) {
      throw new HttpError(403, `Only the person who redeemed it can undo, within ${UNDO_WINDOW_MINUTES} minutes. Contact customer services.`);
    }
  }
  const d = await db();
  const upd = await d.query(
    `update cards set status='active', redeemed_at=null, redeemed_by=null, redeemed_store=null, redeemed_channel=null, redeemed_ref=null
     where id=$1 and status='redeemed' returning id`,
    [card.id],
  );
  if (upd.rows.length === 0) throw new HttpError(409, 'Card changed, try again');
  await logEvent(card.id, 'undo', user, { was_channel: card.redeemed_channel });
  const warnings = await syncCt(card, true, user);
  return { card: present(await getByCode(code), user.role), warnings };
}

export async function voidCard(user, { code, reason }) {
  if (!reason || String(reason).trim().length < 3) throw new HttpError(400, 'A reason is required');
  const card = await getByCode(code);
  if (!card) throw new HttpError(404, 'Code not recognised');
  const d = await db();
  const upd = await d.query(
    `update cards set status='void', void_reason=$2 where id=$1 and status='active' returning id`,
    [card.id, String(reason).trim().slice(0, 300)],
  );
  if (upd.rows.length === 0) throw new HttpError(409, `Only active cards can be voided (card is ${cardState(card)})`);
  await logEvent(card.id, 'void', user, { reason });
  const warnings = await syncCt(card, false, user);
  return { card: present(await getByCode(code), user.role), warnings };
}

// Keep commercetools in step with the ledger. Never throws: failures are logged and surfaced.
async function syncCt(card, isActive, user) {
  if (!ct.enabled()) return [];
  try {
    await ct.setActive(card, isActive);
    const d = await db();
    await d.query('update cards set ct_synced=true where id=$1', [card.id]);
    return [];
  } catch (e) {
    const d = await db();
    await d.query('update cards set ct_synced=false where id=$1', [card.id]);
    await logEvent(card.id, 'ct_sync_failed', user, { error: String(e.message).slice(0, 300), wanted_active: isActive });
    return [
      isActive
        ? 'Saved, but the online code could not be re-enabled. Customer services have been alerted.'
        : 'Saved, but the online code could not be disabled yet. Customer services must check this card.',
    ];
  }
}

export async function resync(user, { code }) {
  const card = await getByCode(code);
  if (!card) throw new HttpError(404, 'Code not recognised');
  const warnings = await syncCt(card, cardState(card) === 'active', user);
  await logEvent(card.id, 'resync', user, {});
  return { card: present(await getByCode(code), user.role), warnings };
}

async function insertCard({ value_pence, sku, order_ref, recipient_email, note, issuance_key }) {
  const d = await db();
  const { year, month, day } = expiryParts(EXPIRY_MONTHS);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateCode();
    const r = await d.query(
      `insert into cards(code, value_pence, sku, order_ref, recipient_email, note, issuance_key, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7, make_timestamptz($8,$9,$10,23,59,59,'Europe/London'))
       on conflict (code) do nothing returning *`,
      [code, value_pence, sku || null, order_ref || null, recipient_email || null, note || null, issuance_key || null, year, month, day],
    );
    if (r.rows[0]) return r.rows[0];
  }
  throw new Error('Could not generate a unique code');
}

export async function issue(user, { value_pence, sku, quantity = 1, recipient_email, order_ref, note }, { issuanceKeyBase } = {}) {
  if (testModeActive()) note = `${note || ''} [TEST]`.trim();
  let value = value_pence;
  if (sku) {
    value = skuMap()[sku];
    if (!value) throw new HttpError(400, `Unknown SKU ${sku}`);
  }
  if (!denominations().includes(value)) throw new HttpError(400, `Value must be one of ${denominations().map((p) => p / 100).join(', ')} pounds`);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new HttpError(400, 'Quantity must be 1 to 20');
  if (recipient_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient_email)) throw new HttpError(400, 'Invalid email address');

  const out = [];
  const warnings = [];
  for (let i = 0; i < quantity; i++) {
    const key = issuanceKeyBase ? `${issuanceKeyBase}|${i}` : null;
    if (key) {
      const d = await db();
      const ex = await d.query(`${SELECT_CARD} where c.issuance_key=$1`, [key]);
      if (ex.rows[0]) {
        out.push({ ...ex.rows[0], _existing: true });
        continue;
      }
    }
    let card;
    try {
      card = await insertCard({ value_pence: value, sku, order_ref, recipient_email, note, issuance_key: key });
    } catch (e) {
      if (key) {
        // concurrent duplicate webhook: pick up what the other request inserted
        const d = await db();
        const ex = await d.query(`${SELECT_CARD} where c.issuance_key=$1`, [key]);
        if (ex.rows[0]) {
          out.push({ ...ex.rows[0], _existing: true });
          continue;
        }
      }
      throw e;
    }
    await logEvent(card.id, 'issue', user, { value_pence: value, order_ref: order_ref || null, via: user ? 'portal' : 'order' });
    if (ct.enabled()) {
      try {
        await ct.createCode(card);
        const d = await db();
        await d.query('update cards set ct_synced=true where id=$1', [card.id]);
        card.ct_synced = true;
      } catch (e) {
        await logEvent(card.id, 'ct_sync_failed', user, { error: String(e.message).slice(0, 300), wanted_active: true });
        warnings.push(`Card ${display(card.code)} created but its online code failed to sync. Use Resync.`);
      }
    }
    out.push(card);
  }
  return { cards: out, warnings };
}

// Called when an online order used a gift card code (CT order -> ledger).
export async function markOnlineRedeemed(code, orderRef) {
  const card = await getByCode(code);
  if (!card) return { found: false };
  const d = await db();
  const upd = await d.query(
    `update cards set status='redeemed', redeemed_at=now(), redeemed_channel='online', redeemed_ref=$2
     where id=$1 and status='active' returning id`,
    [card.id, orderRef],
  );
  if (upd.rows.length === 0) {
    // Already redeemed/void elsewhere: this is the double-spend alarm.
    if (card.redeemed_ref !== orderRef) {
      await logEvent(card.id, 'online_redeem_conflict', null, { order_ref: orderRef, state: cardState(card), first_channel: card.redeemed_channel, first_ref: card.redeemed_ref });
    }
    return { found: true, conflict: card.redeemed_ref !== orderRef };
  }
  await logEvent(card.id, 'redeem', null, { channel: 'online', ref: orderRef });
  return { found: true, conflict: false };
}

export async function search(user, { q, status, limit = 100 }) {
  const d = await db();
  const where = [];
  const params = [];
  if (q) {
    params.push(`%${String(q).trim()}%`);
    const codeLike = `%${String(q).toUpperCase().replace(/[^A-Z0-9]/g, '')}%`;
    params.push(codeLike);
    where.push(`(c.order_ref ilike $${params.length - 1} or c.recipient_email ilike $${params.length - 1} or c.code like $${params.length})`);
  }
  if (status === 'expired') where.push(`(c.status='active' and c.expires_at <= now())`);
  else if (status === 'active') where.push(`(c.status='active' and c.expires_at > now())`);
  else if (status === 'redeemed' || status === 'void') {
    params.push(status);
    where.push(`c.status = $${params.length}`);
  }
  const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
  const r = await d.query(
    `${SELECT_CARD} ${where.length ? 'where ' + where.join(' and ') : ''} order by c.issued_at desc limit ${lim}`,
    params,
  );
  return r.rows.map((c) => present(c, user.role));
}

export async function summary() {
  const d = await db();
  const q = (text) => d.query(text).then((r) => r.rows);
  const [totals] = await q(`
    select
      count(*) filter (where status='active' and expires_at > now())::int as active_n,
      coalesce(sum(value_pence) filter (where status='active' and expires_at > now()),0)::int as active_pence,
      count(*) filter (where status='active' and expires_at <= now())::int as expired_n,
      coalesce(sum(value_pence) filter (where status='active' and expires_at <= now()),0)::int as expired_pence,
      count(*) filter (where status='redeemed')::int as redeemed_n,
      coalesce(sum(value_pence) filter (where status='redeemed'),0)::int as redeemed_pence,
      count(*) filter (where status='void')::int as void_n,
      count(*)::int as issued_n,
      coalesce(sum(value_pence),0)::int as issued_pence
    from cards`);
  const [today] = await q(`
    select
      (select count(*)::int from cards where (issued_at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date) as issued_n,
      (select coalesce(sum(value_pence),0)::int from cards where (issued_at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date) as issued_pence,
      (select count(*)::int from cards where status='redeemed' and (redeemed_at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date) as redeemed_n,
      (select coalesce(sum(value_pence),0)::int from cards where status='redeemed' and (redeemed_at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date) as redeemed_pence`);
  const byValue = await q(`
    select value_pence,
      count(*)::int as issued,
      count(*) filter (where status='redeemed')::int as redeemed,
      count(*) filter (where status='active' and expires_at > now())::int as active
    from cards group by value_pence order by value_pence`);
  const byChannel = await q(`select coalesce(redeemed_channel,'-') as channel, count(*)::int as n, coalesce(sum(value_pence),0)::int as pence from cards where status='redeemed' group by 1`);
  const alerts = await q(`
    select type, count(*)::int as n from events
    where at > now() - interval '24 hours' and type in ('lookup_miss','ct_sync_failed','online_redeem_conflict','redeem_rejected')
    group by type`);
  const [unsynced] = await q(`select count(*)::int as n from cards where ct_synced = false and status='active'`);
  const [forfeited] = await q(`select coalesce(sum((detail->>'forfeited_pence')::int),0)::int as pence from events where type='redeem'`);
  return { totals, today, byValue, byChannel, alerts, unsynced: ct.enabled() ? unsynced.n : 0, forfeited_pence: forfeited.pence };
}

export async function recentEvents({ limit = 100, card_id, type } = {}) {
  const d = await db();
  const params = [];
  const where = [];
  if (card_id) {
    params.push(card_id);
    where.push(`e.card_id = $${params.length}`);
  }
  if (type) {
    params.push(type);
    where.push(`e.type = $${params.length}`);
  }
  const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
  const r = await d.query(
    `select e.id, e.type, e.at, e.store, e.detail, c.code, c.value_pence, u.name as user_name
     from events e left join cards c on c.id = e.card_id left join users u on u.id = e.user_id
     ${where.length ? 'where ' + where.join(' and ') : ''}
     order by e.at desc, e.id desc limit ${lim}`,
    params,
  );
  return r.rows.map((e) => ({ ...e, code: e.code ? display(e.code) : null }));
}
