// netlify/lib/admin-auth.js
// Server-side admin sessions for every admin function (and prep view).
//
//   • The password lives ONLY in the Netlify env var ADMIN_PASSWORD — never in the page source.
//   • admin-login checks it and hands back a signed token (HMAC-SHA256) that expires after 12 hours.
//   • Each admin function calls requireAdmin(event): no valid token → 401, nothing runs.
//   • Fails closed: if ADMIN_PASSWORD isn't set (or is the old, publicly known default), nobody can log in.
//   • Changing ADMIN_PASSWORD (or setting ADMIN_SESSION_SECRET) signs everyone out.
const crypto = require('crypto');

const SESSION_HOURS = 12;
const KNOWN_BAD = new Set(['distinct2024', 'password', 'admin', 'changeme']);

function config() {
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!pw || pw.length < 10 || KNOWN_BAD.has(pw.toLowerCase())) return null;
  const secret = process.env.ADMIN_SESSION_SECRET
    || crypto.createHmac('sha256', 'dcc-admin-session').update(pw + '|' + (process.env.SUPABASE_SERVICE_KEY || '')).digest('hex');
  return { pw, secret };
}

const b64 = buf => Buffer.from(buf).toString('base64url');
const sign = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  if (x.length !== y.length) { crypto.timingSafeEqual(x, x); return false; }
  return crypto.timingSafeEqual(x, y);
}

function checkPassword(candidate) {
  const c = config();
  if (!c) return { ok: false, reason: 'not_configured' };
  // compare digests so length differences don't leak through timing
  const h = v => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(candidate), h(c.pw)) ? { ok: true } : { ok: false, reason: 'wrong' };
}

function issueToken() {
  const c = config();
  if (!c) return null;
  const exp = Date.now() + SESSION_HOURS * 3600e3;
  const payload = b64(JSON.stringify({ exp, n: crypto.randomBytes(6).toString('hex') }));
  return { token: `${payload}.${sign(payload, c.secret)}`, exp };
}

function verifyToken(token) {
  const c = config();
  if (!c || typeof token !== 'string' || token.length > 400) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig || !safeEqual(sig, sign(payload, c.secret))) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now(); } catch (e) { return false; }
}

const deny = (statusCode, error) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error }) });

/** Returns a 401/503 response to send back, or null when the caller is a signed-in admin. */
function requireAdmin(event) {
  if (!config()) return deny(503, 'Admin login is not configured on the server (set ADMIN_PASSWORD in Netlify).');
  const h = event.headers || {};
  const token = h['x-admin-token'] || h['X-Admin-Token'];
  return verifyToken(token) ? null : deny(401, 'Not signed in');
}

module.exports = { requireAdmin, checkPassword, issueToken, verifyToken, SESSION_HOURS };
