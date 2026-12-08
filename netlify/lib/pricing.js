// netlify/lib/pricing.js — server-side prices. Customer orders are re-priced from the menu_items and
// addons tables, so the amount charged never comes from the browser.
const { SUPABASE_URL, headers } = require('./orders');
const UUIDish = /^[0-9a-zA-Z-]{1,64}$/;

async function get(path) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: headers() });
  if (!r.ok) throw new Error(`pricing lookup failed: ${r.status}`);
  return r.json();
}

/**
 * items: { menuItemId: [ {name, price, label, milk, addons:[...]}, ... ] }
 * Returns { items, total_cents, addonPrices } with name/price taken from the database.
 * Throws a user-facing Error for unknown/unavailable items.
 */
async function repriceItems(items) {
  if (!items || typeof items !== 'object' || Array.isArray(items)) throw new Error('Your order is empty.');
  const ids = Object.keys(items);
  if (!ids.length || ids.length > 50 || !ids.every(id => UUIDish.test(id))) throw new Error('Your order is empty.');

  const [menu, addons] = await Promise.all([
    get(`menu_items?id=in.(${ids.map(encodeURIComponent).join(',')})&is_available=eq.true&select=id,name,price_cents`),
    get('addons?is_available=eq.true&select=name,type,price_cents'),
  ]);
  const byId = Object.fromEntries(menu.map(m => [String(m.id), m]));
  const syrup = Object.fromEntries(addons.filter(a => a.type === 'syrup').map(a => [a.name, a.price_cents || 0]));
  const milks = new Set(addons.filter(a => a.type === 'milk').map(a => a.name));

  let total = 0, count = 0;
  const out = {};
  for (const id of ids) {
    const m = byId[id];
    if (!m) throw new Error('Something in your cart is no longer available — please refresh the menu.');
    const list = Array.isArray(items[id]) ? items[id] : [];
    out[id] = list.map(d => {
      if (++count > 60) throw new Error('That order is too large for online ordering — please send us an inquiry.');
      const chosen = (Array.isArray(d.addons) ? d.addons : []).filter(a => a in syrup).slice(0, 10);
      const drink = {
        name: m.name,
        price: m.price_cents,
        label: typeof d.label === 'string' ? d.label.slice(0, 60) : '',
        milk: milks.has(d.milk) ? d.milk : '',
        addons: chosen,
      };
      total += m.price_cents + chosen.reduce((s, a) => s + syrup[a], 0);
      return drink;
    });
  }
  if (!count) throw new Error('Your order is empty.');
  return { items: out, total_cents: total, addonPrices: syrup };
}

module.exports = { repriceItems };
