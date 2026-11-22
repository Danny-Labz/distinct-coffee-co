// netlify/functions/yours-log.js
// PUBLIC: records a Distinct. Yours survey + the drink the guest picked (no personal details).
//   { action:'create', mode, event_id?, answers, profile, recommendations, … } → { id, token }
//   { action:'choose', id, token, name, tweaks, chosen, ai_copy, originals:{opt_in, display} } → { ok }
// The token returned by 'create' is required to update that same row, so one browser can't
// overwrite another's record. Table: yours_creations (RLS on, no public policies; service key here).
const crypto = require('crypto');

const SUPABASE_URL = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const MAX_BODY = 24 * 1024;
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
const db = (extra = {}) => ({ 'Content-Type': 'application/json', apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, ...extra });
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
const obj = v => (v && typeof v === 'object' ? v : null);
const UUID = /^[0-9a-f-]{36}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if ((event.body || '').length > MAX_BODY) return json(413, { error: 'Too large' });
  if (!SUPABASE_SERVICE_KEY) return json(500, { error: 'Not configured' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }

  try {
    if (body.action === 'create') {
      const token = crypto.randomBytes(16).toString('hex');
      const row = {
        mode: body.mode === 'kiosk' ? 'kiosk' : 'online',
        event_id: str(body.event_id, 64),
        engine_version: str(body.engine_version, 40),
        catalog_version: str(body.catalog_version, 40),
        inventory_source: str(body.inventory_source, 20),
        answers: obj(body.answers), profile: obj(body.profile),
        notes: Array.isArray(body.notes) ? body.notes.slice(0, 6).map(n => String(n).slice(0, 200)) : null,
        recommendations: Array.isArray(body.recommendations) ? body.recommendations.slice(0, 5) : null,
        identity: str(body.identity, 30),
        token,
      };
      const res = await fetch(`${SUPABASE_URL}/rest/v1/yours_creations?select=id`, { method: 'POST', headers: db({ Prefer: 'return=representation' }), body: JSON.stringify(row) });
      if (!res.ok) throw new Error(await res.text());
      const [created] = await res.json();
      return json(200, { id: created.id, token });
    }

    if (body.action === 'choose') {
      if (!UUID.test(body.id || '') || !/^[0-9a-f]{32}$/.test(body.token || '')) return json(400, { error: 'Bad id' });
      const chosen = obj(body.chosen);
      const patch = {
        chosen, drink_name: str(body.name, 40), tweaks: Number.isFinite(+body.tweaks) ? Math.min(99, Math.max(0, +body.tweaks)) : 0,
        chosen_at: new Date().toISOString(), flavor_vector: chosen && obj(chosen.vector),
        ai_copy: !!body.ai_copy,
      };
      // Distinct. Originals: only an explicit, affirmative opt-in is recorded (with the display name they chose)
      const o = obj(body.originals);
      if (o && o.opt_in === true) Object.assign(patch, { originals_opt_in: true, originals_display: str(o.display, 24) || 'Anonymous', originals_at: new Date().toISOString() });
      else Object.assign(patch, { originals_opt_in: false, originals_display: null, originals_at: null });
      const res = await fetch(`${SUPABASE_URL}/rest/v1/yours_creations?id=eq.${body.id}&token=eq.${body.token}`, { method: 'PATCH', headers: db({ Prefer: 'return=minimal' }), body: JSON.stringify(patch) });
      if (!res.ok) throw new Error(await res.text());
      return json(200, { ok: true });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('yours-log error:', err.message);
    return json(500, { error: 'Could not save' });
  }
};
