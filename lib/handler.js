import { timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import {
  hashPassword, verifyPassword, DUMMY_HASH, tempPassword, checkPasswordPolicy,
  makeSessionCookie, clearCookie, readSession,
} from './auth.js';
import * as cards from './cards.js';
import { HttpError } from './cards.js';
import { normalise, display } from './codes.js';
import { denominations, skuMap, TEST_PIN, testModeActive } from './config.js';
import * as ct from './commercetools.js';
import { sendGiftCardEmail } from './notify.js';

const json = (res, status, body, headers = {}) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {};
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 100_000) throw new HttpError(413, 'Body too large');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';

async function currentUser(req) {
  const s = readSession(req);
  if (!s) return null;
  const d = await db();
  const r = await d.query('select * from users where id=$1', [s.uid]);
  const u = r.rows[0];
  if (!u || !u.active || u.pass_version !== s.pv) return null;
  return u;
}

const safeUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, store: u.store, must_change: u.must_change });

function requireRole(user, ...roles) {
  if (!roles.includes(user.role)) throw new HttpError(403, 'Not allowed');
}

function secretsEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

async function login(req, res) {
  const { email, password } = await readBody(req);
  const e = String(email || '').trim().toLowerCase();
  const ip = clientIp(req);
  const d = await db();
  const fails = await d.query(
    `select
       count(*) filter (where email=$1)::int as by_email,
       count(*) filter (where ip=$2)::int as by_ip
     from login_attempts where ok=false and at > now() - interval '15 minutes' and (email=$1 or ip=$2)`,
    [e, ip],
  );
  if (fails.rows[0].by_email >= 5 || fails.rows[0].by_ip >= 30) {
    throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes or ask an admin.');
  }
  const r = await d.query('select * from users where email=$1', [e]);
  const u = r.rows[0];
  const ok = await verifyPassword(String(password || ''), u ? u.pass_hash : DUMMY_HASH);
  if (u && ok && u.pending) throw new HttpError(403, 'Your access request is waiting for approval from an admin.');
  if (!u || !u.active || !ok) {
    await d.query('insert into login_attempts(email, ip, ok) values ($1,$2,false)', [e, ip]);
    throw new HttpError(401, 'Incorrect email or password');
  }
  await d.query('insert into login_attempts(email, ip, ok) values ($1,$2,true)', [e, ip]);
  json(res, 200, { user: safeUser(u) }, { 'Set-Cookie': makeSessionCookie(u) });
}


const SIGNUP_DOMAIN = () => (process.env.ALLOWED_SIGNUP_DOMAIN || 'americangolf.co.uk').toLowerCase();

// Self-service request for access. Creates a PENDING account with no role: it cannot sign in
// until an admin approves it and assigns a role (and store). The domain check is only a filter,
// it does not prove the person owns the mailbox, so admins must verify who they are approving.
async function signup(req, res) {
  const { email, name, password } = await readBody(req);
  const e = String(email || '').trim().toLowerCase();
  const n = String(name || '').trim();
  const ip = clientIp(req);
  const d = await db();
  const recent = await d.query(
    `select count(*)::int as n from events where type='signup' and detail->>'ip' = $1 and at > now() - interval '1 hour'`,
    [ip],
  );
  if (recent.rows[0].n >= 5) throw new HttpError(429, 'Too many requests. Try again later.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || !e.endsWith('@' + SIGNUP_DOMAIN())) {
    throw new HttpError(400, `Use your @${SIGNUP_DOMAIN()} email address`);
  }
  if (n.length < 2 || n.length > 80) throw new HttpError(400, 'Enter your full name');
  const bad = checkPasswordPolicy(password);
  if (bad) throw new HttpError(400, bad);
  await cards.logEvent(null, 'signup', null, { ip });
  const existing = await d.query('select id from users where email=$1', [e]);
  if (!existing.rows[0]) {
    await d.query(
      `insert into users(email, name, role, store, pass_hash, active, pending, must_change)
       values ($1,$2,'store',null,$3,false,true,false) on conflict do nothing`,
      [e, n, await hashPassword(password)],
    );
  }
  // Same answer whether or not the address already existed.
  json(res, 200, { ok: true, message: 'Request received. An admin needs to approve it before you can sign in.' });
}

// Test-mode PIN sign-in (see lib/config.js). Rate limited; only exists while the app is unconfigured.
async function pinLogin(req, res) {
  if (!testModeActive()) throw new HttpError(404, 'Not found');
  const { pin } = await readBody(req);
  const ip = clientIp(req);
  const d = await db();
  const f = await d.query(
    `select count(*) filter (where ip=$1)::int as by_ip, count(*)::int as total
     from login_attempts where email='pin' and ok=false and at > now() - interval '15 minutes'`,
    [ip],
  );
  if (f.rows[0].by_ip >= 5 || f.rows[0].total >= 30) throw new HttpError(429, 'Too many wrong PINs. Wait 15 minutes.');
  if (String(pin || '') !== TEST_PIN) {
    await d.query("insert into login_attempts(email, ip, ok) values ('pin',$1,false)", [ip]);
    throw new HttpError(401, 'Wrong PIN');
  }
  let u = (await d.query("select * from users where email='test@test-mode.invalid'")).rows[0];
  if (!u) {
    u = (await d.query(
      `insert into users(email, name, role, store, pass_hash, must_change) values ('test@test-mode.invalid','Test user','admin',null,$1,false)
       on conflict (email) do update set email=excluded.email returning *`,
      [await hashPassword(tempPassword() + tempPassword())],
    )).rows[0];
  }
  json(res, 200, { user: safeUser(u) }, { 'Set-Cookie': makeSessionCookie(u) });
}

async function changePassword(user, req, res) {
  const { current, next } = await readBody(req);
  if (!(await verifyPassword(String(current || ''), user.pass_hash))) throw new HttpError(401, 'Current password is incorrect');
  const bad = checkPasswordPolicy(next);
  if (bad) throw new HttpError(400, bad);
  if (next === current) throw new HttpError(400, 'Choose a different password');
  const d = await db();
  const r = await d.query(
    'update users set pass_hash=$2, pass_version=pass_version+1, must_change=false where id=$1 returning *',
    [user.id, await hashPassword(next)],
  );
  json(res, 200, { user: safeUser(r.rows[0]) }, { 'Set-Cookie': makeSessionCookie(r.rows[0]) });
}

export async function createUser({ email, name, role, store }) {
  if (!['store', 'cs', 'admin'].includes(role)) throw new HttpError(400, 'Invalid role');
  if (!email || !name) throw new HttpError(400, 'Email and name are required');
  if (role === 'store' && !store) throw new HttpError(400, 'Store is required for store users');
  const pw = tempPassword();
  const d = await db();
  try {
    const r = await d.query(
      'insert into users(email, name, role, store, pass_hash) values ($1,$2,$3,$4,$5) returning *',
      [String(email).trim().toLowerCase(), String(name).trim(), role, role === 'store' ? String(store).trim() : null, await hashPassword(pw)],
    );
    return { user: safeUser(r.rows[0]), temp_password: pw };
  } catch (e) {
    if (String(e.message).includes('unique') || e.code === '23505') throw new HttpError(409, 'A user with that email already exists');
    throw e;
  }
}

async function orderWebhook(req, res) {
  if (!secretsEqual(req.headers['x-webhook-secret'], process.env.WEBHOOK_SECRET)) throw new HttpError(401, 'Unauthorised');
  const body = await readBody(req);

  // Accept the normalised shape, or a commercetools message that carries an order id.
  let order = body.order;
  if (!order && body.resource?.typeId === 'order') {
    if (!ct.enabled()) throw new HttpError(501, 'commercetools sync is not enabled');
    const o = await ct.fetchOrder(body.resource.id);
    order = {
      order_ref: o.orderNumber || o.id,
      email: o.customerEmail,
      paid: o.paymentState === 'Paid',
      lines: (o.lineItems || []).map((l) => ({ line_id: l.id, sku: l.variant?.sku, quantity: l.quantity })),
      gift_card_codes: (o.discountCodes || []).map((dc) => dc.discountCode?.obj?.code).filter(Boolean),
    };
  }
  if (!order?.order_ref) throw new HttpError(400, 'order.order_ref is required');

  const result = { order_ref: order.order_ref, issued: [], redeemed: [], conflicts: [] };

  // 1) Cards used on this order (online redemption)
  for (const c of order.gift_card_codes || []) {
    const r = await cards.markOnlineRedeemed(c, order.order_ref);
    if (r.found) {
      result.redeemed.push(display(normalise(c) || c));
      if (r.conflict) result.conflicts.push(display(normalise(c) || c));
    }
  }

  // 2) Gift card products bought on this order (issue), only once paid
  const gcLines = (order.lines || []).filter((l) => skuMap()[l.sku]);
  if (gcLines.length && !order.paid) {
    result.pending = 'order not paid yet, nothing issued';
  } else {
    const issuedCards = [];
    for (const l of gcLines) {
      const r = await cards.issue(null, { sku: l.sku, quantity: l.quantity || 1, recipient_email: order.email, order_ref: order.order_ref }, { issuanceKeyBase: `${order.order_ref}|${l.line_id}` });
      issuedCards.push(...r.cards);
    }
    const fresh = issuedCards.filter((c) => !c._existing);
    result.issued = issuedCards.map((c) => ({ code: display(c.code), value_pence: c.value_pence, existing: !!c._existing }));
    if (fresh.length && order.email) await sendGiftCardEmail({ to: order.email, cards: fresh, orderRef: order.order_ref });
  }
  json(res, 200, result);
}

export async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    // Vercel only routes ONE path segment under /api here, so the client sends 'cards__issue' for '/cards/issue'.
    const path = url.pathname.replace(/^\/api/, '').replace(/\/+$/, '').replace(/__/g, '/') || '/';
    const method = req.method;

    if (method === 'POST' && path === '/webhooks/order') return await orderWebhook(req, res);

    if (method !== 'GET' && method !== 'HEAD' && req.headers['x-requested-with'] !== 'ag') {
      throw new HttpError(400, 'Missing request header');
    }
    if (method === 'GET' && path === '/mode') return json(res, 200, { test_mode: testModeActive() });
    if (method === 'POST' && path === '/pin') return await pinLogin(req, res);
    if (method === 'POST' && path === '/login') return await login(req, res);
    if (method === 'POST' && path === '/signup') return await signup(req, res);
    if (method === 'POST' && path === '/logout') return json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });

    const user = await currentUser(req);
    if (!user) throw new HttpError(401, 'Sign in required');

    if (method === 'GET' && path === '/me') {
      let pending_count = 0;
      if (user.role === 'admin') {
        const dd = await db();
        pending_count = (await dd.query('select count(*)::int as n from users where pending=true')).rows[0].n;
      }
      return json(res, 200, { user: safeUser(user), denominations: denominations(), pending_count, test_mode: testModeActive() });
    }
    if (method === 'POST' && path === '/password') return await changePassword(user, req, res);
    if (user.must_change) throw new HttpError(403, 'You must change your password first', { must_change: true });

    const q = Object.fromEntries(url.searchParams);

    // Everyone signed in (store, cs, admin)
    if (method === 'GET' && path === '/cards/lookup') return json(res, 200, { card: await cards.lookup(user, q.code) });
    if (method === 'POST' && path === '/cards/redeem') return json(res, 200, await cards.redeem(user, await readBody(req)));
    if (method === 'POST' && path === '/cards/undo') return json(res, 200, await cards.undo(user, await readBody(req)));

    // CS and admin
    if (path.startsWith('/cards') || path === '/summary' || path === '/events') requireRole(user, 'cs', 'admin');
    if (method === 'GET' && path === '/cards') return json(res, 200, { cards: await cards.search(user, q) });
    if (method === 'POST' && path === '/cards/issue') {
      const b = await readBody(req);
      return json(res, 200, await cards.issue(user, b).then((r) => ({ cards: r.cards.map((c) => cards.present(c, user.role)), warnings: r.warnings })));
    }
    if (method === 'POST' && path === '/cards/void') return json(res, 200, await cards.voidCard(user, await readBody(req)));
    if (method === 'POST' && path === '/cards/resync') return json(res, 200, await cards.resync(user, await readBody(req)));
    if (method === 'GET' && path === '/summary') return json(res, 200, await cards.summary());
    if (method === 'GET' && path === '/events') return json(res, 200, { events: await cards.recentEvents(q) });

    if (method === 'POST' && path === '/test/reset') {
      if (!testModeActive()) throw new HttpError(403, 'Only available in test mode');
      requireRole(user, 'admin');
      const dd = await db();
      await dd.query('delete from events');
      await dd.query('delete from cards');
      return json(res, 200, { ok: true });
    }
    // Admin only
    if (path.startsWith('/users')) requireRole(user, 'admin');
    const d = await db();
    if (method === 'GET' && path === '/users') {
      const r = await d.query('select id,email,name,role,store,active,pending,must_change,created_at from users order by pending desc, created_at desc');
      return json(res, 200, { users: r.rows });
    }
    if (method === 'POST' && path === '/users') return json(res, 200, await createUser(await readBody(req)));
    if (method === 'POST' && path === '/users/approve') {
      const { id, role, store } = await readBody(req);
      if (!['store', 'cs', 'admin'].includes(role)) throw new HttpError(400, 'Choose a role');
      if (role === 'store' && !String(store || '').trim()) throw new HttpError(400, 'Store is required for store users');
      const r = await d.query(
        `update users set role=$2, store=$3, active=true, pending=false where id=$1 and pending=true returning id,email,name,role,store`,
        [id, role, role === 'store' ? String(store).trim() : null],
      );
      if (!r.rows[0]) throw new HttpError(404, 'No pending request with that id');
      await cards.logEvent(null, 'user_approved', user, { target: r.rows[0].email, role });
      return json(res, 200, { user: r.rows[0] });
    }
    if (method === 'POST' && path === '/users/reject') {
      const { id } = await readBody(req);
      const r = await d.query('delete from users where id=$1 and pending=true returning email', [id]);
      if (!r.rows[0]) throw new HttpError(404, 'No pending request with that id');
      await cards.logEvent(null, 'user_rejected', user, { target: r.rows[0].email });
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/users/reset') {
      const { id } = await readBody(req);
      const pw = tempPassword();
      const r = await d.query('update users set pass_hash=$2, pass_version=pass_version+1, must_change=true where id=$1 returning id,email', [id, await hashPassword(pw)]);
      if (!r.rows[0]) throw new HttpError(404, 'No such user');
      await cards.logEvent(null, 'user_reset', user, { target: r.rows[0].email });
      return json(res, 200, { email: r.rows[0].email, temp_password: pw });
    }
    if (method === 'POST' && path === '/users/active') {
      const { id, active } = await readBody(req);
      if (id === user.id) throw new HttpError(400, 'You cannot disable yourself');
      const r = await d.query('update users set active=$2, pass_version=pass_version+1 where id=$1 returning id,email,active', [id, !!active]);
      if (!r.rows[0]) throw new HttpError(404, 'No such user');
      await cards.logEvent(null, active ? 'user_enabled' : 'user_disabled', user, { target: r.rows[0].email });
      return json(res, 200, { user: r.rows[0] });
    }

    throw new HttpError(404, 'Not found');
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message, ...e.extra });
    console.error('Unhandled error', e);
    return json(res, 500, { error: 'Something went wrong' });
  }
}
