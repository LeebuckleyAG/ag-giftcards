import { scrypt, randomBytes, timingSafeEqual, createHmac, randomInt } from 'node:crypto';
import { promisify } from 'node:util';
import { SESSION_HOURS, testModeActive } from './config.js';

const scryptAsync = promisify(scrypt);
const COOKIE = 'ag_session';

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scryptAsync(password, salt, expected.length);
  return timingSafeEqual(key, expected);
}

// Used to keep login timing similar when the email doesn't exist.
export const DUMMY_HASH = await hashPassword('not-a-real-password');

const PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function tempPassword() {
  let s = '';
  for (let i = 0; i < 16; i++) s += PW_ALPHABET[randomInt(PW_ALPHABET.length)];
  return s;
}

export function checkPasswordPolicy(pw) {
  if (typeof pw !== 'string' || pw.length < 12) return 'Password must be at least 12 characters';
  if (/^(.)\1+$/.test(pw)) return 'Password is too simple';
  return null;
}

function secret() {
  if (testModeActive()) {
    // Unconfigured test mode only: derive a signing key from the database URL (not stored in code).
    return createHmac('sha256', 'ag-giftcards-test-mode').update(process.env.DATABASE_URL || 'local').digest('hex');
  }
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (32+ chars)');
  return s;
}

function sign(payload) {
  return createHmac('sha256', secret()).update(payload).digest('base64url');
}

export function makeSessionCookie(user) {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const payload = Buffer.from(JSON.stringify({ uid: user.id, pv: user.pass_version, exp })).toString('base64url');
  const secure = process.env.COOKIE_INSECURE === '1' ? '' : '; Secure';
  return `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}${secure}`;
}

export function clearCookie() {
  const secure = process.env.COOKIE_INSECURE === '1' ? '' : '; Secure';
  return `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
}

export function readSession(req) {
  const header = req.headers.cookie || '';
  const m = header.split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
  if (!m) return null;
  const [payload, sig] = m.slice(COOKIE.length + 1).split('.');
  if (!payload || !sig) return null;
  let expected;
  try {
    expected = sign(payload);
  } catch {
    return null; // no signing secret configured: treat everyone as signed out
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}
