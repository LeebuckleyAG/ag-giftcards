// No innerHTML anywhere: every value goes in through textContent.
const $app = document.getElementById('app');
const $who = document.getElementById('who');

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};

const gbp = (p) => '£' + (p / 100).toFixed(2);
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }) : '');
const fmtTime = (s) => (s ? new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '');
const parsePounds = (s) => {
  const m = String(s).trim().replace(/^£/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(m)) return null;
  return Math.round(parseFloat(m) * 100);
};

let me = null;
let denominations = [];
let pendingCount = 0;
let testMode = false;

async function api(method, path, body) {
  const [pth, qs] = path.split('?');
  const res = await fetch('/api/' + pth.replace(/^\//, '').replace(/\//g, '__') + (qs ? '?' + qs : ''), {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ag' },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && me && path !== '/login') { me = null; render(); }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status, data });
  return data;
}

const msg = (cls, text) => h('div', { class: 'msg ' + cls }, text);
const pill = (state) => h('span', { class: 'pill ' + state }, state);
const copy = (text) => navigator.clipboard?.writeText(text);

// ---------- login / password ----------
function pinForm() {
  const err = h('div');
  const pin = h('input', { class: 'code-in', inputmode: 'numeric', autocomplete: 'off', maxlength: '4', placeholder: '····', type: 'password' });
  const go = async () => {
    err.replaceChildren();
    try { const r = await api('POST', '/pin', { pin: pin.value }); me = r.user; await boot(); }
    catch (x) { err.replaceChildren(msg('err', x.message)); }
  };
  pin.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  return h('div', { class: 'panel login' },
    h('div', { class: 'msg warn' }, 'TEST MODE. Do not use for real customers: anything created here is throwaway.'),
    h('h2', {}, 'Enter test PIN'), pin, err, h('button', { class: 'big', onclick: go }, 'Continue'));
}

function loginView() {
  const err = h('div');
  const email = h('input', { type: 'email', autocomplete: 'username', required: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const form = h('form', { class: 'panel login', onsubmit: async (e) => {
    e.preventDefault();
    err.replaceChildren();
    try {
      const r = await api('POST', '/login', { email: email.value, password: pw.value });
      me = r.user;
      await boot();
    } catch (x) { err.replaceChildren(msg('err', x.message)); }
  } },
    h('h2', {}, 'Sign in'),
    h('label', {}, 'Email'), email,
    h('label', {}, 'Password'), pw,
    err,
    h('button', { class: 'big' }, 'Sign in'),
    h('p', { class: 'muted' }, 'No account yet? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); showSignup = true; render(); } }, 'Request access')));
  return form;
}


let showSignup = false;
function signupView() {
  const err = h('div');
  const email = h('input', { type: 'email', autocomplete: 'username', placeholder: 'you@americangolf.co.uk', required: true });
  const name = h('input', { autocomplete: 'name', required: true });
  const p1 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  return h('form', { class: 'panel login', onsubmit: async (e) => {
    e.preventDefault();
    err.replaceChildren();
    if (p1.value !== p2.value) return err.replaceChildren(msg('err', 'Passwords do not match'));
    try {
      const r = await api('POST', '/signup', { email: email.value, name: name.value, password: p1.value });
      $app.replaceChildren(h('div', { class: 'panel login' }, h('h2', {}, 'Request received'), msg('ok', r.message),
        h('button', { class: 'secondary big', onclick: () => { showSignup = false; render(); } }, 'Back to sign in')));
    } catch (x) { err.replaceChildren(msg('err', x.message)); }
  } },
    h('h2', {}, 'Request access'),
    h('p', { class: 'muted' }, 'Company email addresses only. Choose your own password (12+ characters). An admin must approve you before you can sign in.'),
    h('label', {}, 'Work email'), email, h('label', {}, 'Full name'), name,
    h('label', {}, 'Choose a password'), p1, h('label', {}, 'Repeat password'), p2,
    err, h('button', { class: 'big' }, 'Request access'),
    h('p', { class: 'muted' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showSignup = false; render(); } }, 'Back to sign in')));
}

function changePasswordView() {
  const err = h('div');
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  return h('form', { class: 'panel login', onsubmit: async (e) => {
    e.preventDefault();
    err.replaceChildren();
    if (n1.value !== n2.value) return err.replaceChildren(msg('err', 'New passwords do not match'));
    try {
      const r = await api('POST', '/password', { current: cur.value, next: n1.value });
      me = r.user;
      render();
    } catch (x) { err.replaceChildren(msg('err', x.message)); }
  } },
    h('h2', {}, 'Choose a new password'),
    h('p', { class: 'muted' }, 'At least 12 characters. You must do this before you can use the portal.'),
    h('label', {}, 'Temporary / current password'), cur,
    h('label', {}, 'New password'), n1,
    h('label', {}, 'Repeat new password'), n2,
    err,
    h('button', { class: 'big' }, 'Save password'));
}

// ---------- check & redeem (everyone) ----------
function checkView() {
  const out = h('div');
  const code = h('input', { class: 'code-in', placeholder: 'XXXX-XXXX-XXXX', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '20' });
  const basket = h('input', { inputmode: 'decimal', placeholder: 'e.g. 59.99' });
  const ref = h('input', { placeholder: 'Till receipt / transaction no. (optional)' });
  let current = null;

  const showCard = (card, extra) => {
    current = card;
    const kids = [];
    kids.push(h('div', { class: 'result ' + (card.state === 'active' ? 'active' : 'bad') },
      h('div', { class: 'mono' }, card.code),
      h('div', { class: 'amt' }, gbp(card.value_pence)),
      h('div', { class: 'st' }, card.state === 'active' ? 'Valid' : card.state === 'redeemed' ? 'Already used' : card.state === 'expired' ? 'Expired' : 'Cancelled'),
      h('div', { class: 'muted' }, 'Valid until ' + fmtDate(card.expires_at)),
      card.state === 'redeemed' ? h('div', { class: 'muted' }, `Used ${fmtTime(card.redeemed_at)} (${card.redeemed_channel})`) : null));
    if (extra) kids.push(...extra);
    if (card.state === 'active') {
      kids.push(h('div', { class: 'sp' }),
        h('div', { class: 'msg warn' }, 'One use only. If the basket is less than the card value, the difference is lost.'),
        h('label', {}, 'Basket total to pay (£)'), basket, h('label', {}, 'Reference'), ref,
        h('button', { class: 'big', onclick: () => doRedeem(false) }, 'Redeem ' + gbp(card.value_pence)));
    }
    out.replaceChildren(...kids);
  };

  async function doRedeem(confirmLoss) {
    const bp = parsePounds(basket.value);
    if (bp == null) return out.prepend(msg('err', 'Enter the basket total first, e.g. 59.99'));
    try {
      const r = await api('POST', '/cards/redeem', { code: current.code, basket_pence: bp, confirm_loss: confirmLoss, ref: ref.value || undefined });
      const kids = [msg('ok', `Redeemed ${gbp(r.card.value_pence)}. Take it as a voucher/manual tender on the till.`), ...r.warnings.map((w) => msg('warn', w))];
      const undoBtn = h('button', { class: 'secondary big', onclick: async () => {
        try { const u = await api('POST', '/cards/undo', { code: r.card.code }); showCard(u.card, [msg('ok', 'Redemption undone. The card is valid again.')]); }
        catch (x) { out.prepend(msg('err', x.message)); }
      } }, 'Undo (sale cancelled)');
      out.replaceChildren(...kids, h('div', { class: 'result bad' }, h('div', { class: 'mono' }, r.card.code), h('div', { class: 'amt' }, gbp(r.card.value_pence)), h('div', { class: 'st' }, 'Used')), undoBtn);
      code.value = '';
    } catch (x) {
      if (x.data?.needs_confirm) {
        out.prepend(h('div', { class: 'msg warn' },
          `Basket is ${gbp(bp)} but the card is ${gbp(x.data.card.value_pence)}. The customer will lose ${gbp(x.data.loss_pence)}. `,
          h('button', { class: 'danger', onclick: () => doRedeem(true) }, 'Customer agrees, redeem anyway')));
      } else { out.prepend(msg('err', x.message)); }
    }
  }

  const doLookup = async () => {
    if (!code.value.trim()) return;
    try { const r = await api('GET', '/cards/lookup?code=' + encodeURIComponent(code.value)); showCard(r.card); }
    catch (x) { out.replaceChildren(msg('err', x.message)); }
  };
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLookup(); });
  return h('div', { class: 'panel' }, h('h2', {}, 'Check or redeem a gift card'),
    h('label', {}, 'Gift card code'), code,
    h('button', { class: 'big', onclick: doLookup }, 'Check card'), out);
}

// ---------- CS: monitor ----------
async function monitorView() {
  const root = h('div');
  const [s, ev] = await Promise.all([api('GET', '/summary'), api('GET', '/events?limit=40')]);
  const t = s.totals; const td = s.today;
  const alertN = (type) => s.alerts.find((a) => a.type === type)?.n || 0;
  const tile = (n, l, alert) => h('div', { class: 'tile' + (alert ? ' alert' : '') }, h('div', { class: 'n' }, n), h('div', { class: 'l' }, l));
  root.append(
    h('div', { class: 'tiles' },
      tile(gbp(t.active_pence), `Outstanding (${t.active_n} ${t.active_n === 1 ? 'card' : 'cards'})`),
      tile(gbp(td.issued_pence), `Sold today (${td.issued_n})`),
      tile(gbp(td.redeemed_pence), `Redeemed today (${td.redeemed_n})`),
      tile(gbp(t.redeemed_pence), `Redeemed in total (${t.redeemed_n})`),
      tile(gbp(s.forfeited_pence), 'Lost to customers on redemption'),
      tile(gbp(t.expired_pence), `Expired unused (${t.expired_n})`)),
    h('div', { class: 'tiles' },
      tile(alertN('online_redeem_conflict'), 'Double-spend alerts (24h)', alertN('online_redeem_conflict') > 0),
      tile(alertN('ct_sync_failed'), 'Online code sync failures (24h)', alertN('ct_sync_failed') > 0),
      tile(s.unsynced, 'Active cards not synced online', s.unsynced > 0),
      tile(alertN('lookup_miss'), 'Unrecognised code attempts (24h)', alertN('lookup_miss') >= 10)),
    h('div', { class: 'panel' }, h('h3', {}, 'By value'),
      h('table', {}, h('thead', {}, h('tr', {}, ['Value', 'Issued', 'Redeemed', 'Outstanding'].map((x) => h('th', {}, x)))),
        h('tbody', {}, s.byValue.map((r) => h('tr', {}, h('td', {}, gbp(r.value_pence)), h('td', {}, r.issued), h('td', {}, r.redeemed), h('td', {}, r.active)))))),
    h('div', { class: 'panel' }, h('h3', {}, 'Recent activity'), eventsTable(ev.events)));
  return root;
}

function eventsTable(events) {
  return h('table', {}, h('thead', {}, h('tr', {}, ['When', 'Event', 'Card', 'Who', 'Detail'].map((x) => h('th', {}, x)))),
    h('tbody', {}, events.map((e) => h('tr', {},
      h('td', {}, fmtTime(e.at)), h('td', {}, e.type.replace(/_/g, ' ')),
      h('td', { class: 'mono' }, e.code || ''), h('td', {}, [e.user_name, e.store].filter(Boolean).join(' / ')),
      h('td', { class: 'muted' }, e.detail && Object.keys(e.detail).length ? Object.entries(e.detail).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}: ${v}`).join(', ') : '')))));
}

// ---------- CS: cards ----------
async function cardsView() {
  const root = h('div');
  const q = h('input', { placeholder: 'Code, order number or email' });
  const status = h('select', {}, ...['', 'active', 'redeemed', 'void', 'expired'].map((s) => h('option', { value: s }, s || 'Any status')));
  const list = h('div'); const detail = h('div');
  const load = async () => {
    const r = await api('GET', `/cards?q=${encodeURIComponent(q.value)}&status=${status.value}`);
    list.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ['Code', 'Value', 'Status', 'Order', 'Buyer email', 'Issued'].map((x) => h('th', {}, x)))),
      h('tbody', {}, r.cards.map((c) => h('tr', { class: 'click', onclick: () => showDetail(c.code) },
        h('td', { class: 'mono' }, c.code), h('td', {}, gbp(c.value_pence)), h('td', {}, pill(c.state)), h('td', {}, c.order_ref || ''), h('td', {}, c.recipient_email || ''), h('td', {}, fmtDate(c.issued_at)))))),
      r.cards.length ? null : h('p', { class: 'muted' }, 'No cards found.'));
  };
  async function showDetail(code) {
    const { card } = await api('GET', '/cards/lookup?code=' + encodeURIComponent(code));
    const events = (await api('GET', `/events?card_id=${card.id}&limit=50`)).events;
    const act = async (path, body, okText) => {
      try { const r = await api('POST', path, body); detail.prepend(msg('ok', okText)); (r.warnings || []).forEach((w) => detail.prepend(msg('warn', w))); await load(); setTimeout(() => showDetail(code), 400); }
      catch (x) { detail.prepend(msg('err', x.message)); }
    };
    const reason = h('input', { placeholder: 'Reason (required to void)' });
    detail.replaceChildren(h('div', { class: 'panel' },
      h('h3', {}, card.code, ' ', pill(card.state)),
      h('p', {}, `${gbp(card.value_pence)} · valid until ${fmtDate(card.expires_at)} · order ${card.order_ref || 'n/a'} · ${card.recipient_email || 'no email'}`),
      card.state === 'redeemed' ? h('p', {}, `Used ${fmtTime(card.redeemed_at)} via ${card.redeemed_channel}${card.redeemed_store ? ' at ' + card.redeemed_store : ''}${card.redeemed_by_name ? ' by ' + card.redeemed_by_name : ''}${card.redeemed_ref ? ' (ref ' + card.redeemed_ref + ')' : ''}`) : null,
      card.void_reason ? h('p', {}, 'Voided: ' + card.void_reason) : null,
      h('p', { class: 'muted' }, 'Online code in sync: ' + (card.ct_synced ? 'yes' : 'no / not enabled')),
      h('div', { class: 'row' },
        card.state === 'active' ? [reason, h('button', { class: 'danger', onclick: () => act('/cards/void', { code: card.code, reason: reason.value }, 'Card voided') }, 'Void card')] : null,
        card.state === 'redeemed' ? h('button', { class: 'secondary', onclick: () => confirm('Undo this redemption? Only do this if the sale did not happen.') && act('/cards/undo', { code: card.code }, 'Redemption undone') }, 'Undo redemption') : null,
        h('button', { class: 'secondary', onclick: () => act('/cards/resync', { code: card.code }, 'Online code resynced') }, 'Resync online code')),
      h('h3', {}, 'History'), eventsTable(events)));
    detail.scrollIntoView({ behavior: 'smooth' });
  }
  q.addEventListener('keydown', (e) => e.key === 'Enter' && load());
  status.addEventListener('change', load);
  root.append(h('div', { class: 'panel' }, h('div', { class: 'row' }, q, status, h('button', { onclick: load }, 'Search'))), detail, h('div', { class: 'panel' }, list));
  await load();
  return root;
}

// ---------- CS: issue ----------
function issueView() {
  const out = h('div');
  const value = h('select', {}, ...denominations.map((p) => h('option', { value: p }, gbp(p))));
  const qty = h('input', { type: 'number', min: '1', max: '20', value: '1' });
  const email = h('input', { type: 'email', placeholder: 'Buyer email (optional)' });
  const order = h('input', { placeholder: 'Order number (optional)' });
  const note = h('input', { placeholder: 'Note, e.g. goodwill reissue ticket 1234' });
  return h('div', { class: 'panel' }, h('h2', {}, 'Issue gift cards'),
    h('p', { class: 'muted' }, 'For manual cases: goodwill, replacements, orders the automatic issue missed. Every card is logged against you.'),
    h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Value'), value), h('div', {}, h('label', {}, 'Quantity'), qty)),
    h('label', {}, 'Buyer email'), email, h('label', {}, 'Order number'), order, h('label', {}, 'Note'), note,
    h('button', { class: 'big', onclick: async () => {
      try {
        const r = await api('POST', '/cards/issue', { value_pence: Number(value.value), quantity: Number(qty.value), recipient_email: email.value || undefined, order_ref: order.value || undefined, note: note.value || undefined });
        const text = r.cards.map((c) => c.code).join('\n');
        out.replaceChildren(msg('ok', `Issued ${r.cards.length} × ${gbp(r.cards[0].value_pence)}. Valid until ${fmtDate(r.cards[0].expires_at)}.`), ...r.warnings.map((w) => msg('warn', w)),
          h('div', { class: 'codes' }, r.cards.map((c) => h('div', {}, c.code))), h('button', { class: 'secondary', onclick: () => copy(text) }, 'Copy codes'));
      } catch (x) { out.replaceChildren(msg('err', x.message)); }
    } }, 'Issue'), out);
}

// ---------- admin: users ----------
async function usersView() {
  const root = h('div'); const out = h('div');
  const email = h('input', { type: 'email', placeholder: 'Email' }); const name = h('input', { placeholder: 'Full name' });
  const role = h('select', {}, ...['store', 'cs', 'admin'].map((r) => h('option', { value: r }, r)));
  const store = h('input', { placeholder: 'Store (store users)' });
  const secretBox = (title, pw) => h('div', { class: 'msg ok' }, `${title} Temporary password (shown once): `, h('span', { class: 'mono' }, pw), ' ', h('button', { class: 'secondary', onclick: () => copy(pw) }, 'Copy'));
  const { users } = await api('GET', '/users');
  const reload = () => render();
  const pendingUsers = users.filter((u) => u.pending);
  if (pendingUsers.length) {
    root.append(h('div', { class: 'panel' }, h('h2', {}, 'Waiting for approval'),
      h('p', { class: 'muted' }, 'Only approve someone you recognise. The email domain is checked, but nobody has proved they own that mailbox.'),
      h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Email', 'Role', 'Store', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, pendingUsers.map((u) => {
          const r = h('select', {}, ...['store', 'cs', 'admin'].map((x) => h('option', { value: x }, x)));
          const st = h('input', { placeholder: 'Store name' });
          return h('tr', {}, h('td', {}, u.name), h('td', {}, u.email), h('td', {}, r), h('td', {}, st),
            h('td', { class: 'right' },
              h('button', { onclick: async () => { try { await api('POST', '/users/approve', { id: u.id, role: r.value, store: st.value }); pendingCount = Math.max(0, pendingCount - 1); render(); } catch (x) { out.replaceChildren(msg('err', x.message)); window.scrollTo(0, 0); } } }, 'Approve'), ' ',
              h('button', { class: 'danger', onclick: async () => { await api('POST', '/users/reject', { id: u.id }); pendingCount = Math.max(0, pendingCount - 1); render(); } }, 'Reject')));
        })))));
  }
  root.append(h('div', { class: 'panel' }, h('h2', {}, 'Add a user'),
    h('div', { class: 'row' }, email, name, role, store),
    h('button', { class: 'big', onclick: async () => {
      try { const r = await api('POST', '/users', { email: email.value, name: name.value, role: role.value, store: store.value }); out.replaceChildren(secretBox(`Created ${r.user.email}.`, r.temp_password)); }
      catch (x) { out.replaceChildren(msg('err', x.message)); }
    } }, 'Create user'), out),
    h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Email', 'Role', 'Store', 'Status', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, users.filter((u) => !u.pending).map((u) => h('tr', {}, h('td', {}, u.name), h('td', {}, u.email), h('td', {}, u.role), h('td', {}, u.store || ''), h('td', {}, u.active ? 'active' : 'disabled'),
        h('td', { class: 'right' },
          h('button', { class: 'secondary', onclick: async () => { const r = await api('POST', '/users/reset', { id: u.id }); out.replaceChildren(secretBox(`Reset ${r.email}.`, r.temp_password)); window.scrollTo(0, 0); } }, 'Reset password'), ' ',
          u.id !== me.id ? h('button', { class: u.active ? 'danger' : 'secondary', onclick: async () => { await api('POST', '/users/active', { id: u.id, active: !u.active }); reload(); } }, u.active ? 'Disable' : 'Enable') : null)))))));
  return root;
}

// ---------- shell ----------
let tab = null;
async function render() {
  $who.replaceChildren();
  if (!me) {
    if (showSignup) return $app.replaceChildren(signupView());
    return $app.replaceChildren(...(testMode ? [pinForm()] : []), loginView());
  }
  $who.append(h('span', {}, `${me.name}${me.store ? ' · ' + me.store : ''} (${me.role})`),
    h('button', { class: 'secondary', onclick: async () => { await api('POST', '/logout'); me = null; tab = null; render(); } }, 'Sign out'));
  if (me.must_change) return $app.replaceChildren(changePasswordView());

  const tabs = me.role === 'store' ? [['check', 'Check / redeem']] : [['monitor', 'Monitor'], ['check', 'Check / redeem'], ['cards', 'Cards'], ['issue', 'Issue'], ...(me.role === 'admin' ? [['users', pendingCount ? `Users (${pendingCount} waiting)` : 'Users']] : [])];
  if (!tab || !tabs.find(([k]) => k === tab)) tab = tabs[0][0];
  const body = h('div');
  const nav = tabs.length > 1 ? h('div', { class: 'tabs' }, tabs.map(([k, label]) => h('button', { class: k === tab ? 'on' : '', onclick: () => { tab = k; render(); } }, label))) : null;
  $app.replaceChildren(...(testMode ? [h('div', { class: 'msg warn' }, 'TEST MODE: throwaway data only. Cards made here are not valid in stores or online. ', me.role === 'admin' ? h('button', { class: 'danger', onclick: async () => { if (confirm('Delete ALL cards and history?')) { await api('POST', '/test/reset'); render(); } } }, 'Wipe test data') : null)] : []), ...(nav ? [nav] : []), body);
  try {
    const views = { monitor: monitorView, check: checkView, cards: cardsView, issue: issueView, users: usersView };
    body.append(await views[tab]());
  } catch (x) { body.append(msg('err', x.message)); }
}

async function boot() {
  try {
    testMode = !!(await api('GET', '/mode')).test_mode;
  } catch { /* ignore */ }
  try {
    const r = await api('GET', '/me');
    me = r.user; denominations = r.denominations; pendingCount = r.pending_count || 0; testMode = !!r.test_mode;
  } catch { me = null; }
  render();
}
boot();
