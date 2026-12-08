// netlify/functions/submit-inquiry.js
// Public catering/event inquiry form → saves the inquiry (service key) and emails Danny + the customer.
//
// Replaces the browser inserting into `inquiries` directly and calling send-notification with arbitrary
// data (which let anyone send our branded email to any address). Here every field is validated and
// length-capped, emails are HTML-escaped, and senders are rate-limited per IP and per email address.
const { SUPABASE_URL, headers } = require('../lib/orders');
const { inquiryEmails } = require('./send-notification');

const PER_IP_MAX = 5, PER_IP_WINDOW_MS = 60 * 60 * 1000;   // per warm function instance
const PER_EMAIL_PER_DAY = 3;                                 // enforced against the database
const hits = new Map();

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2})?$/;
const json = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const ip = (event.headers['x-nf-client-connection-ip'] || event.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < PER_IP_WINDOW_MS);
  if (recent.length >= PER_IP_MAX) return json(429, { error: 'Too many inquiries — please try again later or email Danny@DistinctCoffeeCo.com.' });

  let b;
  try { b = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid request' }); }
  if (str(b.website, 200)) return json(200, { ok: true });   // honeypot: bots fill hidden fields

  const row = {
    name:       str(b.name, 120),
    email:      str(b.email, 200).toLowerCase(),
    phone:      str(b.phone, 40),
    event_type: str(b.event_type, 80),
    guests:     str(String(b.guests ?? ''), 20),
    event_date: DATE.test(b.event_date || '') ? b.event_date : null,
    start_time: TIME.test(b.start_time || '') ? b.start_time : null,
    end_time:   TIME.test(b.end_time || '') ? b.end_time : null,
    address:    str(b.address, 300) || null,
    message:    str(b.message, 4000),
    status:     'new',
  };
  if (!row.name || !EMAIL.test(row.email)) return json(400, { error: 'Please include your name and a valid email.' });

  try {
    const since = new Date(now - 864e5).toISOString();
    const countRes = await fetch(`${SUPABASE_URL}/rest/v1/inquiries?select=id&email=eq.${encodeURIComponent(row.email)}&created_at=gte.${since}`, { headers: headers() });
    if (countRes.ok && (await countRes.json()).length >= PER_EMAIL_PER_DAY) {
      return json(429, { error: "We've already got your recent inquiries — we'll be in touch soon!" });
    }

    let res = await fetch(`${SUPABASE_URL}/rest/v1/inquiries`, { method: 'POST', headers: headers({ Prefer: 'return=minimal' }), body: JSON.stringify(row) });
    if (!res.ok) {
      const t = await res.text();
      // booking columns not migrated yet → still save the inquiry without them
      if (/start_time|end_time|address/.test(t)) {
        const { start_time, end_time, address, ...rest } = row;
        res = await fetch(`${SUPABASE_URL}/rest/v1/inquiries`, { method: 'POST', headers: headers({ Prefer: 'return=minimal' }), body: JSON.stringify(rest) });
      }
      if (!res.ok) throw new Error(t);
    }
    recent.push(now); hits.set(ip, recent);

    try { await inquiryEmails(row); } catch (e) { console.warn('inquiry email failed:', e.message); }
    return json(200, { ok: true });
  } catch (err) {
    console.error('submit-inquiry error:', err.message);
    return json(500, { error: 'Could not send — please try again.' });
  }
};
