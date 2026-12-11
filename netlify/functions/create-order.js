// netlify/functions/create-order.js
// SECURED (service role key): creates a customer order and returns the saved
// row. orders has RLS with a public INSERT policy but no public SELECT, so
// insert + return=representation from the browser fails with 42501.
// Same pattern as admin-addons.js.

const { requireAdmin } = require('../lib/admin-auth');
const { repriceItems } = require('../lib/pricing');
const { taxFor } = require('../lib/tax');
const SUPABASE_URL = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

// The public customer-facing order page may only create orders in these
// states; paid/fulfilled etc. are normally set server-side by the Stripe
// webhook or admin, never trusted directly from a customer's browser.
const ALLOWED_STATUSES = ['pending', 'reserved'];

// Counter Mode (operator-only, unlisted page) legitimately submits orders
// that are already paid — payment was collected separately in the Stripe
// Dashboard app, not through this order. It flags that explicitly via
// source: 'counter', which is the only way status: 'paid' is honored here;
// Counter orders must carry a signed-in admin session (x-admin-token), so nobody can spoof a paid order.
const COUNTER_MODE_ALLOWED_STATUSES = ['pending', 'reserved', 'paid'];

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  try {
    const order = JSON.parse(event.body || '{}');

    delete order.id;
    delete order.created_at;

    const isCounterMode = order.source === 'counter';
    delete order.source; // internal flag only — not a real orders column
    if (isCounterMode) {
      const denied = requireAdmin(event);
      if (denied) return denied;
    }
    // Customer orders: names, prices and the total come from the menu in the database, not the browser.
    // (Counter Mode is a signed-in operator, so its cart is taken as entered.)
    if (!isCounterMode) {
      try {
        const priced = await repriceItems(order.items);
        order.items = priced.items;
        order.total_cents = priced.total_cents;
      } catch (e) {
        return { statusCode: 400, body: JSON.stringify({ error: e.message }) };
      }
      order.payment_method = order.payment_method === 'pay_at_event' ? 'pay_at_event' : 'pay_now';
    }
    // Florida sales tax (Admin → Tax), at the event's county. total_cents becomes what the customer pays.
    const subtotal = Math.max(0, Math.round(Number(order.total_cents) || 0));
    const t = await taxFor(subtotal, order.event_id);
    Object.assign(order, {
      subtotal_cents: t.subtotal_cents, tax_cents: t.tax_cents, state_tax_cents: t.state_tax_cents,
      surtax_cents: t.surtax_cents, tax_rate: t.tax_rate, tax_county: t.tax_county || null,
      tax_included: t.tax_included, total_cents: t.total_cents,
    });

    // server-owned fields — never accepted from the browser
    ['stripe_session', 'confirmation_sent_at', 'sms_sent_at', 'loyalty_processed_at', 'fulfilled_at'].forEach(k => delete order[k]);

    const allowedStatuses = isCounterMode ? COUNTER_MODE_ALLOWED_STATUSES : ALLOWED_STATUSES;
    if (!allowedStatuses.includes(order.status)) order.status = 'pending';

    // SMS consent record: a boolean from the checkbox, plus a server-side
    // timestamp so we have proof of when consent was given.
    order.sms_consent = order.sms_consent === true && !!order.phone;
    if (order.sms_consent) order.sms_consent_at = new Date().toISOString();
    else delete order.sms_consent_at;

    const insert = (body) => fetch(`${SUPABASE_URL}/rest/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Prefer': 'return=representation',
      },
      body: JSON.stringify(body),
    });

    let res = await insert(order);

    // If the consent columns haven't been added to the table yet, don't lose
    // the order — save it without them. Fails safe: no consent recorded
    // means no texts are sent.
    if (!res.ok) {
      const errText = await res.text();
      if (/sms_consent|tax_|subtotal_cents|surtax_cents/.test(errText)) {
        console.warn('orders consent/tax columns missing — saving without them:', errText.slice(0, 200));
        const { sms_consent, sms_consent_at, subtotal_cents, tax_cents, state_tax_cents, surtax_cents, tax_rate, tax_county, tax_included, ...rest } = order;
        res = await insert(/sms_consent/.test(errText) ? rest : { ...rest, sms_consent, sms_consent_at });
      } else {
        throw new Error(errText);
      }
    }
    if (!res.ok) throw new Error(await res.text());
    const saved = await res.json();
    return { statusCode: 200, body: JSON.stringify(saved[0]) };
  } catch (err) {
    console.error('create-order error:', err.message);
    return { statusCode: 500, body: JSON.stringify({ error: 'Could not save order' }) };
  }
};
