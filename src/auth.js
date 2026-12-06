// Proste logowanie jednym hasłem (APP_PASSWORD) + podpisane ciasteczko sesji.
import crypto from 'node:crypto';
import { config } from './config.js';
import { sessionSecret } from './db.js';

const COOKIE = 'studia_sid';
const MAX_AGE_DAYS = 365;
const attempts = new Map();

function sign(payload) {
  return crypto.createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
}

function issue() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + MAX_AGE_DAYS * 86400000 })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verify(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now();
  } catch {
    return false;
  }
}

function readCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

function passwordOk(given) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(config.appPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

// Bez APP_PASSWORD aplikacja działa bez logowania (każdy z linkiem ma dostęp).
export const passwordRequired = () => Boolean(config.appPassword);

export function isAuthed(req) {
  if (!passwordRequired()) return true;
  return verify(readCookie(req));
}

export function requireAuth(req, res, next) {
  if (isAuthed(req)) return next();
  res.status(401).json({ error: 'Zaloguj się.' });
}

export function loginHandler(req, res) {
  const ip = req.ip || 'x';
  const now = Date.now();
  const rec = attempts.get(ip) || { n: 0, until: 0, first: now };
  if (rec.until > now) {
    return res.status(429).json({ error: 'Za dużo prób. Spróbuj ponownie za kilka minut.' });
  }
  if (now - rec.first > 15 * 60 * 1000) Object.assign(rec, { n: 0, first: now });
  if (!config.appPassword || !passwordOk(req.body?.password)) {
    rec.n += 1;
    if (rec.n >= 8) rec.until = now + 10 * 60 * 1000;
    attempts.set(ip, rec);
    return res.status(401).json({ error: 'Nieprawidłowe hasło.' });
  }
  attempts.delete(ip);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${encodeURIComponent(issue())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_DAYS * 86400}${req.secure ? '; Secure' : ''}`,
  );
  res.json({ ok: true });
}

export function logoutHandler(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
}
