// netlify/functions/send-sms.js
// Sends an order confirmation SMS via Twilio's REST API directly (no SDK
// needed — one HTTP call, consistent with how the other integrations here
// are built). Called from the same place the confirmation email fires, so
// SMS and email always go out together, exactly once per real order.
//
// Every order-confirmation SMS always sends regardless of consent status —
// it's transactional, tied to something the customer just did. But the
// FIRST message ever sent to a given phone number gets a consent line
// appended ("Reply YES for future order & loyalty texts"), so future
// non-transactional messages (like a loyalty reward notice) have a real
// opt-in to point to, per how the Twilio campaign is registered.

//
// SECURED: callers send only { order_id }. The phone number and the text are taken from the order in the
// database (never from the request), the order must have SMS consent and be confirmed (paid, or
// pay-at-event), each order texts at most once (orders.sms_sent_at), and one phone number gets at most
// 6 confirmation texts a day — so this can't be used to text arbitrary numbers or messages.
const { loadOrder, claimOnce, releaseClaim, confirmable } = require('../lib/orders');
const SUPABASE_URL = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const DAILY_LIMIT_PER_PHONE = 6;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

function normalizePhone(phone) {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  const TWILIO_ACCOUNT_SID  = process.env.TWILIO_ACCOUNT_SID;
  const TWILIO_AUTH_TOKEN   = process.env.TWILIO_AUTH_TOKEN;
  const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER;

  try {
    const { order_id } = JSON.parse(event.body || '{}');
    const order = await loadOrder(order_id);
    if (!order) return { statusCode: 404, body: JSON.stringify({ error: 'Order not found' }) };
    if (!confirmable(order)) return { statusCode: 409, body: JSON.stringify({ error: 'Order not confirmed yet' }) };
    const to = String(order.phone || '');
    const pickupLine = order.pickup_time === 'ASAP — In-Person Order' ? "We're starting on it now!" : `Pickup: ${order.pickup_time || 'TBD'}`;
    const message = `Distinct. Coffee Co. — Order confirmed! PIN: ${order.pickup_pin}. ${pickupLine} — ${order.event_name || ''}`.slice(0, 300);

    // No explicit opt-in checkbox on the order = no text.
    if (order.sms_consent !== true || !to) {
      return { statusCode: 200, body: JSON.stringify({ skipped: true, reason: 'no SMS consent' }) };
    }

    // Basic normalization — require a phone number with at least 10 digits.
    // If it doesn't look like a real number, skip silently rather than fail
    // the whole order over a malformed phone field.
    const digits = to.replace(/[^\d+]/g, '');
    if (digits.replace(/\D/g, '').length < 10) {
      return { statusCode: 200, body: JSON.stringify({ skipped: true, reason: 'invalid phone number' }) };
    }

    const normalized = normalizePhone(to);
    const supaHeaders = { 'Content-Type': 'application/json', 'apikey': SUPABASE_SERVICE_KEY, 'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}` };

    // per-number daily cap (protects people from being flooded with texts via throwaway orders)
    const since = new Date(Date.now() - 864e5).toISOString();
    const capRes = await fetch(`${SUPABASE_URL}/rest/v1/orders?select=id,phone&sms_sent_at=gte.${since}&phone=ilike.*${normalized.slice(-4)}*`, { headers: supaHeaders });
    const recentToPhone = capRes.ok ? (await capRes.json()).filter(o => normalizePhone(o.phone) === normalized).length : 0;
    if (recentToPhone >= DAILY_LIMIT_PER_PHONE) return { statusCode: 200, body: JSON.stringify({ skipped: true, reason: 'daily limit for this number' }) };

    // once per order
    if (!(await claimOnce(order.id, 'sms_sent_at'))) return { statusCode: 200, body: JSON.stringify({ skipped: true, reason: 'already sent' }) };

    let finalMessage = message;

    // Belt-and-suspenders: carrier-level STOP blocking happens regardless of
    // this check, but we also honor our own opt-out record so this never
    // even attempts a send to someone who's told us to stop. Also doubles
    // as our "have we ever contacted this number before" lookup.
    let existingMember = null;
    try {
      const lookupRes = await fetch(
        `${SUPABASE_URL}/rest/v1/loyalty_members?phone=eq.${encodeURIComponent(normalized)}&select=id,sms_opted_out,sms_consented`,
        { headers: supaHeaders }
      );
      const matches = await lookupRes.json();
      if (matches.length) {
        existingMember = matches[0];
        if (existingMember.sms_opted_out) {
          return { statusCode: 200, body: JSON.stringify({ skipped: true, reason: 'recipient opted out' }) };
        }
        if (!existingMember.sms_consented) {
          // They've now ticked the consent box, which counts as opt-in.
          await fetch(`${SUPABASE_URL}/rest/v1/loyalty_members?id=eq.${existingMember.id}`, {
            method: 'PATCH',
            headers: supaHeaders,
            body: JSON.stringify({ sms_consented: true }),
          });
        }
      }
    } catch (lookupErr) {
      console.warn('Opt-out lookup failed, proceeding with send:', lookupErr);
      // Don't block a legitimate send over a lookup hiccup — carrier-level
      // STOP enforcement is still the backstop either way.
    }

    if (!existingMember) {
      // First message to this number. They ticked the SMS consent box, so no
      // YES-reply is needed; just create the tracking record as consented.
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/loyalty_members`, {
          method: 'POST',
          headers: supaHeaders,
          body: JSON.stringify({ phone: normalized, sms_consented: true, sms_opted_out: false }),
        });
      } catch (createErr) {
        console.warn('Could not create tracking record for new phone number:', createErr);
        // Not fatal — worst case we ask for consent again next time.
      }
    }

    // Assume US numbers if no country code was given
    const toFormatted = digits.startsWith('+') ? digits : `+1${digits.replace(/\D/g, '')}`;

    const auth = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64');

    const params = new URLSearchParams({
      To:   toFormatted,
      From: TWILIO_PHONE_NUMBER,
      Body: finalMessage,
    });

    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      }
    );

    const result = await res.json();

    if (!res.ok) {
      console.error('Twilio error:', result);
      await releaseClaim(order.id, 'sms_sent_at');
      // Don't fail the caller's flow over an SMS delivery issue — email is
      // the reliable fallback. Just report it so it shows in function logs.
      return { statusCode: 200, body: JSON.stringify({ sent: false, error: result.message || 'Twilio send failed' }) };
    }

    return { statusCode: 200, body: JSON.stringify({ sent: true, sid: result.sid }) };

  } catch (err) {
    console.error('send-sms error:', err);
    return { statusCode: 200, body: JSON.stringify({ sent: false, error: err.message }) };
  }
};
