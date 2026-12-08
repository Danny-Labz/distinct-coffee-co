// netlify/functions/admin-login.js
// POST { password } → { token, exp }  (see netlify/lib/admin-auth.js)
// Slows down and rate-limits failed attempts so the password can't be guessed by brute force.
const { checkPassword, issueToken } = require('../lib/admin-auth');

const fails = new Map();                 // per warm instance: ip → [timestamps of failures]
const WINDOW = 15 * 60e3, MAX_FAILS = 8;
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });
const sleep = ms => new Promise(r => setTimeout(r, ms));

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  const ip = event.headers['x-nf-client-connection-ip'] || event.headers['client-ip'] || 'unknown';
  const now = Date.now();
  const recent = (fails.get(ip) || []).filter(t => now - t < WINDOW);
  if (recent.length >= MAX_FAILS) return json(429, { error: 'Too many attempts. Try again in a few minutes.' });

  let password = '';
  try { password = String(JSON.parse(event.body || '{}').password || '').slice(0, 200); } catch (e) { /* empty */ }
  const res = checkPassword(password);
  if (res.reason === 'not_configured') return json(503, { error: 'Admin login is not set up yet. Add ADMIN_PASSWORD (10+ characters) in Netlify → Site configuration → Environment variables, then redeploy.' });
  if (!res.ok) {
    recent.push(now); fails.set(ip, recent);
    if (fails.size > 5000) fails.clear();
    await sleep(600);
    return json(401, { error: 'Incorrect password' });
  }
  fails.delete(ip);
  return json(200, issueToken());
};
