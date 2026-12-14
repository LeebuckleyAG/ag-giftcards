// Local preview: in-process Postgres (PGlite), seeded demo users. NOT for production.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { setDb, pgliteAdapter } from '../lib/db.js';

if (process.env.DEV_TEST_MODE !== '1') {
  process.env.SESSION_SECRET ||= 'dev-secret-dev-secret-dev-secret-dev-secret';
  process.env.WEBHOOK_SECRET ||= 'dev-webhook';
}
process.env.COOKIE_INSECURE = '1';
setDb(await pgliteAdapter(PGlite));
const { handle, createUser } = await import('../lib/handler.js');
const { db } = await import('../lib/db.js');
const { hashPassword } = await import('../lib/auth.js');

const demo = [
  ['admin@example.test', 'Demo Admin', 'admin', null],
  ['cs@example.test', 'Demo CS', 'cs', null],
  ['store@example.test', 'Demo Store', 'store', 'Demo Store'],
];
const d = await db();
for (const [email, name, role, store] of demo) {
  const r = await createUser({ email, name, role, store });
  await d.query('update users set pass_hash=$2, must_change=false where email=$1', [email, await hashPassword('demo-password-1234')]);
}
console.log('Demo logins (password demo-password-1234): admin@example.test, cs@example.test, store@example.test');

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) return handle(req, res);
  const p = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  try {
    const file = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end('not found');
  }
}).listen(3000, () => console.log('http://localhost:3000'));
