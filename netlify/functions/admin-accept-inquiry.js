// netlify/functions/admin-accept-inquiry.js
// ADMIN (signed-in session, see netlify/lib/admin-auth.js): turn a catering inquiry into a booked event on the calendar.
//   { action:'accept', inquiry_id, event:{ name, date_value, start_time?, end_time?, location? } }
//      → creates a PRIVATE event (never shown publicly / no pre-orders), links it to the inquiry,
//        and marks the inquiry 'accepted'. Safe to call twice: an already-linked inquiry returns its event.
//   { action:'decline', inquiry_id }      → marks the inquiry 'declined'
//   { action:'unbook', inquiry_id }       → removes the private event and puts the inquiry back to 'contacted'
// Client details (name, email, phone, address) stay on the inquiry, which is admin-only;
// the events table is publicly readable, so the event row only carries the date/time and a generic name.
const { requireAdmin } = require('../lib/admin-auth');
const SUPABASE_URL = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
const db = (extra = {}) => ({ 'Content-Type': 'application/json', apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, ...extra });
const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2})?$/;
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

async function sb(path, opts = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: db(opts.headers) });
  if (!res.ok) throw new Error(await res.text());
  return res.status === 204 ? null : res.json();
}

function displayDate(iso) {
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
function fmtTime(t) {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}${m ? ':' + String(m).padStart(2, '0') : ''} ${ap}`;
}

exports.handler = async (event) => {
  const denied = requireAdmin(event);   // signed-in admins only (netlify/lib/admin-auth.js)
  if (denied) return denied;

  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }
  const id = body.inquiry_id;
  if (!UUID.test(id || '')) return json(400, { error: 'inquiry_id required' });

  try {
    const [inq] = await sb(`inquiries?id=eq.${id}&select=*`);
    if (!inq) return json(404, { error: 'Inquiry not found' });

    if (body.action === 'decline') {
      await sb(`inquiries?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'declined' }) });
      return json(200, { ok: true });
    }

    if (body.action === 'unbook') {
      if (inq.event_id) await sb(`events?id=eq.${inq.event_id}&kind=eq.private`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      await sb(`inquiries?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: 'contacted', event_id: null, accepted_at: null }) });
      return json(200, { ok: true });
    }

    if (body.action !== 'accept') return json(400, { error: 'Unknown action' });

    // already booked → return the existing event (no duplicates from double clicks)
    if (inq.event_id) {
      const [ev] = await sb(`events?id=eq.${inq.event_id}&select=*`);
      if (ev) return json(200, { ok: true, event: ev, existing: true });
    }

    const e = body.event || {};
    const date = str(e.date_value, 10) || inq.event_date;
    if (!DATE.test(date || '')) return json(400, { error: 'A date is needed to book this event.' });
    const start = TIME.test(e.start_time || '') ? e.start_time : (inq.start_time || null);
    const end = TIME.test(e.end_time || '') ? e.end_time : (inq.end_time || null);
    if (start && end && end <= start) return json(400, { error: 'End time must be after the start time.' });
    const name = str(e.name, 80) || `Private ${inq.event_type || 'Event'}`;

    const [ev] = await sb('events?select=*', {
      method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        name, kind: 'private', inquiry_id: id, is_active: false,
        date: displayDate(date), date_value: date, start_time: start, end_time: end,
        pickup_hours: start ? `${fmtTime(start)}${end ? ' – ' + fmtTime(end) : ''}` : '',
        location: str(e.location, 80),   // keep this general (city/venue); the full address stays on the inquiry
      }),
    });
    // keep the inquiry in step with what was booked (admin may have adjusted the date/time/address)
    const patch = { status: 'accepted', event_id: ev.id, accepted_at: new Date().toISOString(), event_date: date, start_time: start, end_time: end };
    if (typeof e.address === 'string') patch.address = str(e.address, 200) || null;
    try { await sb(`inquiries?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) }); }
    catch (err) { await sb(`events?id=eq.${ev.id}`, { method: 'DELETE' }).catch(() => {}); throw err; }   // don't leave an orphan event
    return json(200, { ok: true, event: ev });
  } catch (err) {
    console.error('admin-accept-inquiry error:', err.message);
    return json(500, { error: err.message });
  }
};
