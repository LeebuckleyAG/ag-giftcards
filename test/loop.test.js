import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';

process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.WEBHOOK_SECRET = 'whsec';
process.env.COOKIE_INSECURE = '1';

const { setDb, pgliteAdapter, db } = await import('../lib/db.js');
setDb(await pgliteAdapter(PGlite));
const { handle, createUser } = await import('../lib/handler.js');
const { hashPassword } = await import('../lib/auth.js');
const { normalise, display, expiryParts } = await import('../lib/codes.js');

let server, base;
before(async () => {
  server = http.createServer(handle);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  const d = await db();
  for (const [email, name, role, store] of [
    ['admin@t.test', 'Admin', 'admin', null],
    ['cs@t.test', 'CS', 'cs', null],
    ['s1@t.test', 'Store One', 'store', 'Store 1'],
    ['s2@t.test', 'Store Two', 'store', 'Store 2'],
    ['victim@t.test', 'Victim', 'store', 'Store 9'],
  ]) {
    await createUser({ email, name, role, store });
    await d.query('update users set pass_hash=$2, must_change=false where email=$1', [email, await hashPassword('correct-horse-battery')]);
  }
});
after(() => server.close());

class Client {
  cookie = '';
  async call(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-requested-with': 'ag', cookie: this.cookie, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json() };
  }
  async login(email, password = 'correct-horse-battery') {
    return this.call('POST', '/api/login', { email, password });
  }
}
const as = async (email) => {
  const c = new Client();
  const r = await c.login(email);
  assert.equal(r.status, 200, `login ${email}`);
  return c;
};

test('code helpers', () => {
  assert.equal(normalise('abcd-efgh-jkmn'), 'ABCDEFGHJKMN');
  assert.equal(normalise('abcd efgh jkm0'), null); // 0 not in alphabet
  assert.equal(display('ABCDEFGHJKMN'), 'ABCD-EFGH-JKMN');
  assert.deepEqual(expiryParts(6, new Date('2026-08-31T12:00:00Z')), { year: 2027, month: 2, day: 28 });
  assert.deepEqual(expiryParts(6, new Date('2026-12-14T12:00:00Z')), { year: 2027, month: 6, day: 14 });
});

test('auth: needs login, csrf header, lockout, role limits', async () => {
  const anon = new Client();
  assert.equal((await anon.call('GET', '/api/summary')).status, 401);
  assert.equal((await anon.call('POST', '/api/login', { email: 'x', password: 'y' }, { 'x-requested-with': '' })).status, 400);

  const victim = new Client();
  for (let i = 0; i < 5; i++) assert.equal((await victim.login('victim@t.test', 'wrong')).status, 401);
  assert.equal((await victim.login('victim@t.test', 'correct-horse-battery')).status, 429, 'locked after 5 failures');

  const store = await as('s1@t.test');
  assert.equal((await store.call('GET', '/api/summary')).status, 403);
  assert.equal((await store.call('POST', '/api/cards/issue', { value_pence: 1000 })).status, 403);
  assert.equal((await store.call('GET', '/api/users')).status, 403);
  const cs = await as('cs@t.test');
  assert.equal((await cs.call('GET', '/api/users')).status, 403);
  assert.equal((await cs.call('GET', '/api/summary')).status, 200);
});

test('issue -> lookup -> redeem; second redeem rejected; double-spend race', async () => {
  const cs = await as('cs@t.test');
  const issued = await cs.call('POST', '/api/cards/issue', { value_pence: 2500, quantity: 2, recipient_email: 'a@b.co', order_ref: 'ORD-1' });
  assert.equal(issued.status, 200);
  const [c1, c2] = issued.body.cards;
  assert.match(c1.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(c1.state, 'active');

  const s1 = await as('s1@t.test');
  const look = await s1.call('GET', `/api/cards/lookup?code=${c1.code.toLowerCase().replace(/-/g, ' ')}`);
  assert.equal(look.status, 200);
  assert.equal(look.body.card.value_pence, 2500);
  assert.equal(look.body.card.recipient_email, undefined, 'store view hides email');

  const r1 = await s1.call('POST', '/api/cards/redeem', { code: c1.code, basket_pence: 3000, ref: 'TILL-9' });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.card.state, 'redeemed');
  const r2 = await s1.call('POST', '/api/cards/redeem', { code: c1.code, basket_pence: 3000 });
  assert.equal(r2.status, 409);

  // race: two stores redeem the same card at the same instant
  const s2 = await as('s2@t.test');
  const results = await Promise.all([
    s1.call('POST', '/api/cards/redeem', { code: c2.code, basket_pence: 2500 }),
    s2.call('POST', '/api/cards/redeem', { code: c2.code, basket_pence: 2500 }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409], 'exactly one wins');
});

test('basket below card value needs explicit confirmation and records forfeit', async () => {
  const cs = await as('cs@t.test');
  const { body } = await cs.call('POST', '/api/cards/issue', { sku: 'AG-GC-50' });
  const code = body.cards[0].code;
  const s1 = await as('s1@t.test');
  const warn = await s1.call('POST', '/api/cards/redeem', { code, basket_pence: 3000 });
  assert.equal(warn.status, 409);
  assert.equal(warn.body.needs_confirm, true);
  assert.equal(warn.body.loss_pence, 2000);
  assert.equal((await s1.call('GET', `/api/cards/lookup?code=${code}`)).body.card.state, 'active', 'nothing redeemed yet');
  const ok = await s1.call('POST', '/api/cards/redeem', { code, basket_pence: 3000, confirm_loss: true });
  assert.equal(ok.status, 200);
  const sum = await cs.call('GET', '/api/summary');
  assert.ok(sum.body.forfeited_pence >= 2000);
});

test('undo: redeemer within window, others blocked, cs always', async () => {
  const cs = await as('cs@t.test');
  const code = (await cs.call('POST', '/api/cards/issue', { value_pence: 1000 })).body.cards[0].code;
  const s1 = await as('s1@t.test');
  const s2 = await as('s2@t.test');
  await s1.call('POST', '/api/cards/redeem', { code, basket_pence: 1000 });
  assert.equal((await s2.call('POST', '/api/cards/undo', { code })).status, 403);
  assert.equal((await s1.call('POST', '/api/cards/undo', { code })).status, 200);
  await s1.call('POST', '/api/cards/redeem', { code, basket_pence: 1000 });
  const d = await db();
  await d.query(`update cards set redeemed_at = now() - interval '30 minutes' where code=$1`, [normalise(code)]);
  assert.equal((await s1.call('POST', '/api/cards/undo', { code })).status, 403, 'window passed');
  assert.equal((await cs.call('POST', '/api/cards/undo', { code })).status, 200, 'cs override');
});

test('void and expiry', async () => {
  const cs = await as('cs@t.test');
  const s1 = await as('s1@t.test');
  const a = (await cs.call('POST', '/api/cards/issue', { value_pence: 1500 })).body.cards[0].code;
  assert.equal((await cs.call('POST', '/api/cards/void', { code: a })).status, 400, 'reason required');
  assert.equal((await cs.call('POST', '/api/cards/void', { code: a, reason: 'fraud order' })).status, 200);
  assert.equal((await s1.call('POST', '/api/cards/redeem', { code: a, basket_pence: 2000 })).status, 409);

  const b = (await cs.call('POST', '/api/cards/issue', { value_pence: 1500 })).body.cards[0].code;
  const d = await db();
  await d.query(`update cards set expires_at = now() - interval '1 minute' where code=$1`, [normalise(b)]);
  const r = await s1.call('POST', '/api/cards/redeem', { code: b, basket_pence: 2000 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /expired/);
});

test('issue validation', async () => {
  const cs = await as('cs@t.test');
  assert.equal((await cs.call('POST', '/api/cards/issue', { value_pence: 3000 })).status, 400, 'not a denomination');
  assert.equal((await cs.call('POST', '/api/cards/issue', { sku: 'NOPE' })).status, 400);
  assert.equal((await cs.call('POST', '/api/cards/issue', { value_pence: 1000, quantity: 99 })).status, 400);
});

test('lookup guessing is throttled per user', async () => {
  const s2 = await as('s2@t.test');
  let last;
  for (let i = 0; i < 12; i++) last = await s2.call('GET', '/api/cards/lookup?code=AAAA-BBBB-CCCC');
  assert.equal(last.status, 429);
});

test('order webhook: secret, unpaid, paid issue, idempotent, online redeem, conflict', async () => {
  const wh = (body, secret = 'whsec') => new Client().call('POST', '/api/webhooks/order', body, { 'x-webhook-secret': secret, 'x-requested-with': '' });
  assert.equal((await wh({ order: { order_ref: 'X' } }, 'wrong')).status, 401);

  const unpaid = await wh({ order: { order_ref: 'ORD-77', email: 'buyer@x.co', paid: false, lines: [{ line_id: 'L1', sku: 'AG-GC-25', quantity: 1 }] } });
  assert.equal(unpaid.body.issued.length, 0);

  const order = { order_ref: 'ORD-77', email: 'buyer@x.co', paid: true, lines: [{ line_id: 'L1', sku: 'AG-GC-25', quantity: 2 }, { line_id: 'L2', sku: 'SHIRT', quantity: 1 }] };
  const first = await wh({ order });
  assert.equal(first.body.issued.length, 2);
  const again = await wh({ order });
  assert.deepEqual(again.body.issued.map((c) => c.code), first.body.issued.map((c) => c.code), 'replay returns same cards, no duplicates');
  assert.ok(again.body.issued.every((c) => c.existing));
  const d = await db();
  assert.equal((await d.query(`select count(*)::int n from cards where order_ref='ORD-77'`)).rows[0].n, 2);

  // online redemption
  const code = first.body.issued[0].code;
  const used = await wh({ order: { order_ref: 'ORD-90', lines: [], gift_card_codes: [code] } });
  assert.deepEqual(used.body.redeemed, [code]);
  assert.equal(used.body.conflicts.length, 0);
  // same card used again on another order = alarm
  const dup = await wh({ order: { order_ref: 'ORD-91', lines: [], gift_card_codes: [code] } });
  assert.deepEqual(dup.body.conflicts, [code]);
  const cs = await as('cs@t.test');
  const sum = await cs.call('GET', '/api/summary');
  assert.ok(sum.body.alerts.find((a) => a.type === 'online_redeem_conflict'));
});

test('summary and search', async () => {
  const cs = await as('cs@t.test');
  const s = await cs.call('GET', '/api/summary');
  assert.equal(s.status, 200);
  assert.ok(s.body.totals.issued_n > 5);
  assert.ok(s.body.byValue.length >= 3);
  const found = await cs.call('GET', '/api/cards?q=ORD-77');
  assert.equal(found.body.cards.length, 2);
  const ev = await cs.call('GET', '/api/events?limit=5');
  assert.equal(ev.body.events.length, 5);
});

test('users: must change temp password; admin can reset/disable', async () => {
  const admin = await as('admin@t.test');
  const created = await admin.call('POST', '/api/users', { email: 'new@t.test', name: 'New', role: 'store', store: 'Store 3' });
  assert.equal(created.status, 200);
  const nu = new Client();
  assert.equal((await nu.login('new@t.test', created.body.temp_password)).status, 200);
  assert.equal((await nu.call('GET', '/api/cards/lookup?code=AAAA-BBBB-CCCC')).status, 403, 'blocked until password changed');
  assert.equal((await nu.call('POST', '/api/password', { current: created.body.temp_password, next: 'short' })).status, 400);
  assert.equal((await nu.call('POST', '/api/password', { current: created.body.temp_password, next: 'a-much-longer-password-1' })).status, 200);
  assert.equal((await nu.call('GET', '/api/cards/lookup?code=AAAA-BBBB-CCCC')).status, 404);

  await admin.call('POST', '/api/users/active', { id: created.body.user.id, active: false });
  assert.equal((await nu.call('GET', '/api/me')).status, 401, 'disabled user kicked out immediately');
});

test('self-service access request: domain-locked, pending until an admin approves', async () => {
  const anon = new Client();
  const good = { email: 'Sam.Smith@AmericanGolf.co.uk', name: 'Sam Smith', password: 'my-own-long-password' };
  assert.equal((await anon.call('POST', '/api/signup', { ...good, email: 'sam@gmail.com' })).status, 400, 'other domains rejected');
  assert.equal((await anon.call('POST', '/api/signup', { ...good, email: 'sam@americangolf.co.uk.evil.com' })).status, 400, 'suffix trick rejected');
  assert.equal((await anon.call('POST', '/api/signup', { ...good, password: 'short' })).status, 400);
  assert.equal((await anon.call('POST', '/api/signup', { ...good, role: 'admin' })).status, 200, 'extra role field is ignored');

  // generic answer when the address is already registered, and the original password is not overwritten
  const dup = await anon.call('POST', '/api/signup', { ...good, password: 'a-different-password-1' });
  assert.equal(dup.status, 200);

  // cannot sign in yet, with a clear message only once the password is right
  const c = new Client();
  assert.equal((await c.login('sam.smith@americangolf.co.uk', 'wrong-password-here')).status, 401);
  const pend = await c.login('sam.smith@americangolf.co.uk', 'my-own-long-password');
  assert.equal(pend.status, 403);
  assert.match(pend.body.error, /approval/);
  assert.equal((await c.login('sam.smith@americangolf.co.uk', 'a-different-password-1')).status, 401, 'duplicate request did not replace the password');

  const admin = await as('admin@t.test');
  const cs = await as('cs@t.test');
  assert.equal((await cs.call('POST', '/api/users/approve', { id: 1, role: 'store', store: 'X' })).status, 403, 'only admins approve');
  const me = await admin.call('GET', '/api/me');
  assert.ok(me.body.pending_count >= 1);
  const list = await admin.call('GET', '/api/users');
  const row = list.body.users.find((u) => u.email === 'sam.smith@americangolf.co.uk');
  assert.equal(row.pending, true);
  assert.equal((await admin.call('POST', '/api/users/approve', { id: row.id, role: 'store' })).status, 400, 'store needed');
  assert.equal((await admin.call('POST', '/api/users/approve', { id: row.id, role: 'store', store: 'Warrington' })).status, 200);

  const ok = await c.login('sam.smith@americangolf.co.uk', 'my-own-long-password');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'store');
  assert.equal(ok.body.user.must_change, false, 'keeps the password they chose');
  assert.equal((await c.call('GET', '/api/cards/lookup?code=AAAA-BBBB-CCCC')).status, 404, 'can use the store screen');
  assert.equal((await c.call('GET', '/api/summary')).status, 403);

  // reject removes only pending requests
  await anon.call('POST', '/api/signup', { email: 'drop@americangolf.co.uk', name: 'Drop Me', password: 'another-long-password' });
  const drop = (await admin.call('GET', '/api/users')).body.users.find((u) => u.email === 'drop@americangolf.co.uk');
  assert.equal((await admin.call('POST', '/api/users/reject', { id: drop.id })).status, 200);
  assert.equal((await admin.call('POST', '/api/users/reject', { id: row.id })).status, 404, 'cannot reject an approved user');
});

test('signup is throttled per IP', async () => {
  const anon = new Client();
  let last;
  for (let i = 0; i < 6; i++) {
    last = await anon.call('POST', '/api/signup', { email: `flood${i}@americangolf.co.uk`, name: 'Flood Test', password: 'flood-long-password-1' }, { 'x-forwarded-for': '203.0.113.9' });
  }
  assert.equal(last.status, 429);
});

test('test mode: PIN works only while unconfigured, rate limited, switches off when configured', async () => {
  const saved = { s: process.env.SESSION_SECRET, w: process.env.WEBHOOK_SECRET };
  try {
    // configured => no test mode, PIN endpoint does not exist
    assert.equal((await new Client().call('GET', '/api/mode')).body.test_mode, false);
    assert.equal((await new Client().call('POST', '/api/pin', { pin: '1738' })).status, 404);

    delete process.env.SESSION_SECRET;
    delete process.env.WEBHOOK_SECRET;
    const c = new Client();
    assert.equal((await c.call('GET', '/api/mode')).body.test_mode, true);
    assert.equal((await c.call('POST', '/api/pin', { pin: '0000' }, { 'x-forwarded-for': '198.51.100.7' })).status, 401);
    const ok = await c.call('POST', '/api/pin', { pin: '1738' }, { 'x-forwarded-for': '198.51.100.8' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, 'admin');
    const issued = await c.call('POST', '/api/cards/issue', { value_pence: 1000 });
    assert.equal(issued.status, 200);
    assert.match(issued.body.cards[0].note, /\[TEST\]/, 'test cards are labelled');
    assert.equal((await c.call('POST', '/api/test/reset')).status, 200);
    assert.equal((await c.call('GET', '/api/summary')).body.totals.issued_n, 0, 'wiped');

    // brute force: 5 wrong PINs from one IP locks that IP
    const b = new Client();
    for (let i = 0; i < 5; i++) assert.equal((await b.call('POST', '/api/pin', { pin: '1111' }, { 'x-forwarded-for': '198.51.100.99' })).status, 401);
    assert.equal((await b.call('POST', '/api/pin', { pin: '1738' }, { 'x-forwarded-for': '198.51.100.99' })).status, 429);

    // setting a webhook secret (real config) turns test mode off again
    process.env.WEBHOOK_SECRET = 'whsec';
    assert.equal((await new Client().call('GET', '/api/mode')).body.test_mode, false);
    assert.equal((await new Client().call('POST', '/api/pin', { pin: '1738' }, { 'x-forwarded-for': '198.51.100.8' })).status, 404);
    assert.equal((await c.call('POST', '/api/test/reset')).status, 401, 'old test session stops working once secrets are set');
  } finally {
    process.env.SESSION_SECRET = saved.s;
    process.env.WEBHOOK_SECRET = saved.w;
  }
});

test('single-segment API paths (as used on Vercel) reach the same routes', async () => {
  const cs = await as('cs@t.test');
  const issued = await cs.call('POST', '/api/cards__issue', { value_pence: 1500 });
  assert.equal(issued.status, 200);
  const look = await cs.call('GET', `/api/cards__lookup?code=${issued.body.cards[0].code}`);
  assert.equal(look.status, 200);
  assert.equal((await cs.call('POST', '/api/cards__void', { code: issued.body.cards[0].code, reason: 'path test' })).status, 200);
  const wh = await new Client().call('POST', '/api/webhooks__order', { order: { order_ref: 'SEG-1' } }, { 'x-webhook-secret': 'whsec', 'x-requested-with': '' });
  assert.equal(wh.status, 200);
});
