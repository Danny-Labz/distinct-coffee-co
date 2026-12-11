// netlify/lib/tax.js — server side of js/tax-calc.js: loads Admin → Tax settings and the event's county.
const { SUPABASE_URL, headers } = require('./orders');
const calc = require('../../js/tax-calc.js');

async function loadSettings() {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/tax_settings?id=eq.1&select=*`, { headers: headers() });
    if (!r.ok) return calc.normalize(null);          // table not created yet → tax off
    return calc.normalize((await r.json())[0]);
  } catch { return calc.normalize(null); }
}

async function eventCounty(eventId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(eventId || ''))) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/events?id=eq.${eventId}&select=tax_county`, { headers: headers() });
    if (!r.ok) return null;
    const row = (await r.json())[0];
    return row && row.tax_county || null;
  } catch { return null; }
}

/** Tax for an order's subtotal at its event's county (or the default county). */
async function taxFor(subtotalCents, eventId) {
  const [settings, county] = await Promise.all([loadSettings(), eventCounty(eventId)]);
  return calc.compute(subtotalCents, county, settings);
}

module.exports = { loadSettings, taxFor, compute: calc.compute };
