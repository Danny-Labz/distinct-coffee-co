// js/tax-calc.js — Florida sales tax math, shared by the browser (order/counter/admin) and the
// Netlify functions (create-order, create-checkout), so what the customer sees is what gets charged.
//
// Florida: 6% state + the county's discretionary sales surtax (Miami-Dade 1%, Broward 1% → 7%).
// Since July 2021 tax is rounded to the nearest cent (no bracket table). Prepared food and drinks —
// including hot coffee from a cart — are taxable. Rates live in tax_settings, editable in Admin → Tax.
(function (root) {
  const DEFAULTS = {
    enabled: false,
    pricing_mode: 'add',            // 'add' = tax added at checkout · 'included' = menu prices already include tax
    state_rate: 6,
    counties: [{ name: 'Miami-Dade', surtax: 1 }, { name: 'Broward', surtax: 1 }],
    default_county: 'Miami-Dade',
    filing_frequency: 'monthly',
    label: 'FL sales tax',
  };

  function normalize(s) {
    const out = Object.assign({}, DEFAULTS, s || {});
    out.state_rate = Number(out.state_rate) || 0;
    out.counties = (Array.isArray(out.counties) ? out.counties : DEFAULTS.counties)
      .filter(c => c && c.name).map(c => ({ name: String(c.name), surtax: Number(c.surtax) || 0 }));
    if (!out.counties.find(c => c.name === out.default_county)) out.default_county = (out.counties[0] || {}).name || '';
    return out;
  }

  const round = x => Math.round(x + 1e-9);   // cents; half-cent rounds up

  /**
   * subtotalCents: what the menu prices add up to.
   * Returns { subtotal_cents, taxable_cents, tax_cents, state_tax_cents, surtax_cents, total_cents,
   *           tax_rate, tax_county, tax_included }
   */
  function compute(subtotalCents, countyName, settings) {
    const s = normalize(settings);
    const sub = Math.max(0, Math.round(Number(subtotalCents) || 0));
    const county = s.counties.find(c => c.name === countyName) || s.counties.find(c => c.name === s.default_county) || { name: '', surtax: 0 };
    const rate = s.state_rate + county.surtax;                // percent
    const base = { subtotal_cents: sub, tax_rate: rate, tax_county: county.name, tax_included: s.pricing_mode === 'included' };
    if (!s.enabled || rate <= 0) return Object.assign(base, { taxable_cents: sub, tax_cents: 0, state_tax_cents: 0, surtax_cents: 0, total_cents: sub, tax_rate: 0, tax_included: false });

    let taxable, tax;
    if (s.pricing_mode === 'included') {
      taxable = round(sub / (1 + rate / 100));
      tax = sub - taxable;
    } else {
      taxable = sub;
      tax = round(sub * rate / 100);
    }
    // split for the DR-15 return: surtax is reported separately by county
    const surtax = rate ? round(tax * county.surtax / rate) : 0;
    return Object.assign(base, {
      taxable_cents: taxable, tax_cents: tax, state_tax_cents: tax - surtax, surtax_cents: surtax,
      total_cents: s.pricing_mode === 'included' ? sub : sub + tax,
    });
  }

  const api = { DEFAULTS, normalize, compute };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DCCTax = api;
})(typeof window !== 'undefined' ? window : globalThis);
