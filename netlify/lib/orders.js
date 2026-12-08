// netlify/lib/orders.js — shared, server-side order helpers for the confirmation functions.
const SUPABASE_URL = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const KEY = () => process.env.SUPABASE_SERVICE_KEY;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = (extra = {}) => ({ 'Content-Type': 'application/json', apikey: KEY(), Authorization: `Bearer ${KEY()}`, ...extra });

async function loadOrder(id) {
  if (!UUID.test(String(id || ''))) return null;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${id}&select=*&limit=1`, { headers: headers() });
  if (!res.ok) throw new Error(await res.text());
  const rows = await res.json();
  return rows[0] || null;
}

/**
 * Atomically mark a once-only step as done (e.g. 'confirmation_sent_at').
 * Returns true only for the first caller — retries, double clicks and replays get false.
 */
async function claimOnce(id, column) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${id}&${column}=is.null`, {
    method: 'PATCH', headers: headers({ Prefer: 'return=representation' }), body: JSON.stringify({ [column]: new Date().toISOString() }),
  });
  if (!res.ok) {
    const t = await res.text();
    // Guard columns not added yet (supabase/2026-12-08_security_hardening.sql) → behave as before, don't block the send.
    if (t.includes(column)) { console.warn(`orders.${column} missing — run the security migration`); return true; }
    throw new Error(t);
  }
  return (await res.json()).length === 1;
}

/** Undo a claim when the step itself failed, so a later retry can try again. */
async function releaseClaim(id, column) {
  await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${id}`, { method: 'PATCH', headers: headers({ Prefer: 'return=minimal' }), body: JSON.stringify({ [column]: null }) }).catch(() => {});
}

/** Pay-online orders only count once paid; pay-at-event orders are confirmed when placed. */
function confirmable(order) {
  if (!order || order.status === 'cancelled') return false;
  if (order.payment_method === 'pay_at_event') return true;
  return ['paid', 'fulfilled'].includes(order.status);
}

const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** HTML-escape every string inside an object/array (numbers, booleans, null untouched). */
function escapeDeep(v) {
  if (typeof v === 'string') return esc(v);
  if (Array.isArray(v)) return v.map(escapeDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, escapeDeep(x)]));
  return v;
}

module.exports = { SUPABASE_URL, loadOrder, claimOnce, releaseClaim, confirmable, escapeDeep, headers };
