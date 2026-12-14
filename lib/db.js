import { SCHEMA } from './schema.js';
import { hashPassword } from './auth.js';

let impl = null;
let ready = null;

// Tests / local dev inject an in-process Postgres (PGlite) here.
export function setDb(db) {
  impl = db;
  ready = null;
}

async function connect() {
  if (impl) return impl;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'off' ? false : { rejectUnauthorized: false },
    max: 3,
  });
  impl = {
    query: (text, params) => pool.query(text, params),
    exec: (text) => pool.query(text),
  };
  return impl;
}

export async function db() {
  const d = await connect();
  if (!ready) ready = d.exec(SCHEMA).then(() => bootstrapAdmin(d));
  await ready;
  return d;
}

export async function pgliteAdapter(PGlite, dataDir) {
  const p = dataDir ? new PGlite(dataDir) : new PGlite();
  await p.waitReady;
  return {
    query: (text, params) => p.query(text, params),
    exec: (text) => p.exec(text),
  };
}

// First-run convenience: if there are no users yet and BOOTSTRAP_ADMIN_* are set, create that admin
// (must change the password at first login). Remove the env vars afterwards.
async function bootstrapAdmin(d) {
  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !pw) return;
  const n = await d.query('select count(*)::int as n from users');
  if (n.rows[0].n > 0) return;
  await d.query(
    "insert into users(email, name, role, pass_hash, must_change) values ($1, $2, 'admin', $3, true) on conflict do nothing",
    [email, process.env.BOOTSTRAP_ADMIN_NAME || 'Admin', await hashPassword(pw)],
  );
}
