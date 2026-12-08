// netlify/functions/admin-yours.js
// ADMIN (signed-in session, see netlify/lib/admin-auth.js): Distinct. Yours inventory + creations.
//   { action:'inventory', items:[{ ingredient_id, on_hand }] }   upsert on-hand list for kiosk/event mode
//   { action:'creations', limit?, mode?, days? }                 latest surveys + chosen drinks
const { requireAdmin } = require('../lib/admin-auth');
const SUPABASE_URL = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
const db = (extra = {}) => ({ 'Content-Type': 'application/json', apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, ...extra });
const ID = /^[a-z0-9_]{2,40}$/;

exports.handler = async (event) => {
  const denied = requireAdmin(event);   // signed-in admins only (netlify/lib/admin-auth.js)
  if (denied) return denied;

  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  try {
    const body = JSON.parse(event.body || '{}');

    if (body.action === 'inventory') {
      const items = (Array.isArray(body.items) ? body.items : []).filter(i => i && ID.test(i.ingredient_id)).slice(0, 200)
        .map(i => ({ ingredient_id: i.ingredient_id, on_hand: !!i.on_hand, updated_at: new Date().toISOString() }));
      if (!items.length) return json(400, { error: 'Nothing to save' });
      const res = await fetch(`${SUPABASE_URL}/rest/v1/yours_inventory?on_conflict=ingredient_id`, {
        method: 'POST', headers: db({ Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(items),
      });
      if (!res.ok) throw new Error(await res.text());
      return json(200, { ok: true, saved: items.length });
    }

    if (body.action === 'creations') {
      const limit = Math.min(500, Math.max(1, +body.limit || 200));
      const days = Math.min(365, Math.max(1, +body.days || 90));
      const since = new Date(Date.now() - days * 864e5).toISOString();
      const base = 'id,created_at,mode,event_id,answers,recommendations,chosen,drink_name,tweaks,chosen_at,notes';
      const extra = ',identity,ai_copy,originals_opt_in,originals_display,originals_at';
      const tail = `&created_at=gte.${since}&order=created_at.desc&limit=${limit}` + (body.mode === 'online' || body.mode === 'kiosk' ? `&mode=eq.${body.mode}` : '');
      let res = await fetch(`${SUPABASE_URL}/rest/v1/yours_creations?select=${base}${extra}${tail}`, { headers: db() });
      if (!res.ok) res = await fetch(`${SUPABASE_URL}/rest/v1/yours_creations?select=${base}${tail}`, { headers: db() });   // before the v2 columns exist
      if (!res.ok) throw new Error(await res.text());
      return json(200, { rows: await res.json() });
    }

    return json(400, { error: 'Unknown action' });
  } catch (err) {
    console.error('admin-yours error:', err.message);
    const missing = /relation .*yours_/.test(err.message) || /PGRST205|Could not find the table/.test(err.message);
    return json(missing ? 424 : 500, { error: missing ? 'setup' : err.message });
  }
};
